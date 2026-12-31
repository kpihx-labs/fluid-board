"""Fluid Board HTTP BFF Server — stdlib only.

Serves:
- Static UI from www/ (SPA routes + /login)
- /health and /demo + /api/demo/* (unauthenticated read-only preview)
- /api/auth/{login,logout,me}
- /api/settings (GET/PUT)
- /api/audit (GET)
- /api/v1/* authenticated proxy to Fluid daemon Unix socket (/run/fluid/api.sock)
  or TCP URL (FLUID_API_URL), with live SSE streaming and standalone --mock fallback.
"""

from __future__ import annotations

import argparse
import http.client
import json
import mimetypes
import os
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from fluid_board import __version__
from fluid_board.auth import COOKIE_NAME, AuthManager
from fluid_board.mock_api import MockFluidBackend
from fluid_board.store import DEFAULT_SETTINGS, BoardStore

MAX_BODY = 1_000_000


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str, timeout: float = 30.0):
        super().__init__("localhost", timeout=timeout)
        self._socket_path = socket_path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._socket_path)
        self.sock = sock


class BoardApp:
    def __init__(
        self,
        *,
        www_dir: Path,
        data_dir: Path,
        auth: AuthManager,
        api_sock: str = "/run/fluid/api.sock",
        api_url: str = "",
        fluid_token: str = "",
        mock_mode: bool = False,
    ) -> None:
        self.www_dir = www_dir
        self.store = BoardStore(data_dir)
        self.auth = auth
        self.api_sock = api_sock
        self.api_url = api_url.rstrip("/")
        self.fluid_token = fluid_token
        self.mock_mode = mock_mode
        self.mock = MockFluidBackend() if mock_mode else None
        # Always available, isolated read-only snapshot for the public /demo preview.
        # Never receives writes, never touches the audit store or live daemon.
        self.demo_mock = MockFluidBackend()

    def _open_upstream(
        self,
        method: str,
        raw_path: str,
        body: bytes | None = None,
        *,
        timeout: float = 30.0,
    ) -> tuple[http.client.HTTPConnection, http.client.HTTPResponse]:
        headers: dict[str, str] = {}
        if body is not None:
            headers["Content-Type"] = "application/json"
            headers["Content-Length"] = str(len(body))
        if self.fluid_token:
            headers["X-Fluid-Token"] = self.fluid_token

        if self.api_url:
            parsed = urllib.parse.urlparse(self.api_url)
            cls = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
            conn = cls(parsed.hostname or "127.0.0.1", parsed.port or (443 if parsed.scheme == "https" else 80), timeout=timeout)
            conn.request(method, raw_path, body=body, headers=headers)
            return conn, conn.getresponse()

        conn = _UnixHTTPConnection(self.api_sock, timeout=timeout)
        conn.request(method, raw_path, body=body, headers=headers)
        return conn, conn.getresponse()


def make_handler(app: BoardApp) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            # Structured minimal stdout log (no tokens/cookies)
            sys.stdout.write(f"[fluid-board] {self.address_string()} {fmt % args}\n")
            sys.stdout.flush()

        def _client_ip(self) -> str:
            fwd = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
            return fwd or self.client_address[0]

        def _is_https(self) -> bool:
            return self.headers.get("X-Forwarded-Proto", "").lower() == "https"

        def _send_json(
            self,
            code: int,
            payload: Any,
            *,
            extra_headers: dict[str, str] | None = None,
        ) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(raw)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            if length > MAX_BODY:
                raise ValueError("request body too large")
            return json.loads(self.rfile.read(length).decode("utf-8"))

        def _session(self) -> dict[str, Any] | None:
            cookie_hdr = self.headers.get("Cookie", "")
            if not cookie_hdr:
                return None
            c = SimpleCookie()
            try:
                c.load(cookie_hdr)
            except Exception:
                return None
            morsel = c.get(COOKIE_NAME)
            if morsel is None:
                return None
            return app.auth.verify_token(morsel.value)

        def _require_auth(self, *, admin: bool = False, check_csrf: bool = False) -> dict[str, Any] | None:
            sess = self._session()
            if sess is None:
                self._send_json(401, {"error": "authentication required"})
                return None
            if admin and sess.get("r") != "admin":
                self._send_json(403, {"error": "admin role required"})
                return None
            if check_csrf:
                hdr = self.headers.get("X-CSRF-Token", "").strip()
                if not hdr or hdr != sess.get("csrf"):
                    self._send_json(403, {"error": "invalid CSRF token"})
                    return None
            return sess

        @staticmethod
        def _is_demo_path(path: str) -> bool:
            return path == "/api/demo" or path.startswith("/api/demo/")

        def _reject_demo_write(self) -> None:
            self._send_json(405, {"error": "demo mode is read-only"}, extra_headers={"Allow": "GET"})

        def _send_demo(self, sub: str) -> None:
            # Public, unauthenticated, GET-only preview backed by a static mock snapshot.
            if sub in ("", "/"):
                self._send_json(200, {"demo": True, "read_only": True})
                return
            if sub == "/settings":
                self._send_json(200, dict(DEFAULT_SETTINGS))
                return
            if sub == "/audit":
                self._send_json(200, {"entries": []})
                return
            code, payload = app.demo_mock.handle_get(sub)
            self._send_json(code, payload)

        def _serve_static(self, rel_path: str) -> None:
            clean = rel_path.lstrip("/") or "index.html"
            target = (app.www_dir / clean).resolve()
            root = app.www_dir.resolve()
            if not str(target).startswith(str(root)) or not target.is_file():
                # SPA fallback for client routes (/login, /infras, /stacks, ...)
                target = root / "index.html"
            if not target.is_file():
                self._send_json(404, {"error": "asset not found"})
                return
            data = target.read_bytes()
            ctype, _ = mimetypes.guess_type(str(target))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            if target.suffix in (".html", ".js", ".css"):
                self.send_header("Cache-Control", "no-cache")
            else:
                self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.end_headers()
            self.wfile.write(data)

        def _proxy_v1(self, method: str, sess: dict[str, Any], body_dict: dict[str, Any] | None = None) -> None:
            parsed = urllib.parse.urlparse(self.path)
            sub = parsed.path[len("/api/v1") :] or "/"

            if app.mock is not None:
                if method == "GET":
                    code, payload = app.mock.handle_get(sub)
                else:
                    code, payload = app.mock.handle_post(sub, body_dict or {})
                if method != "GET":
                    op = sub[len("/ops/") :] if sub.startswith("/ops/") else sub
                    app.store.append_audit(
                        user=sess["u"],
                        role=sess["r"],
                        method=method,
                        path=parsed.path,
                        op=op,
                        infra=str((body_dict or {}).get("infra") or ""),
                        status=code,
                        params=body_dict,
                    )
                self._send_json(code, payload)
                return

            # Live Fluid daemon proxy (Unix socket or TCP)
            is_sse = method == "GET" and sub.endswith("/stream")
            raw_body = json.dumps(body_dict).encode("utf-8") if body_dict is not None else None
            try:
                conn, resp = app._open_upstream(
                    method,
                    self.path,
                    body=raw_body,
                    timeout=(None if is_sse else 30.0),
                )
            except OSError as exc:
                self._send_json(502, {"error": f"fluid daemon unreachable: {exc}"})
                return

            try:
                if is_sse and resp.status == 200:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Connection", "keep-alive")
                    self.end_headers()
                    while True:
                        line = resp.readline()
                        if not line:
                            break
                        self.wfile.write(line)
                        self.wfile.flush()
                    return

                data = resp.read()
                if method != "GET":
                    op = sub[len("/ops/") :] if sub.startswith("/ops/") else sub
                    qs = urllib.parse.parse_qs(parsed.query)
                    infra = (qs.get("infra") or [str((body_dict or {}).get("infra") or "")])[0]
                    app.store.append_audit(
                        user=sess["u"],
                        role=sess["r"],
                        method=method,
                        path=parsed.path,
                        op=op,
                        infra=infra,
                        status=resp.status,
                        params=body_dict,
                    )
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.getheader("Content-Type") or "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                try:
                    conn.close()
                except OSError:
                    pass

        def do_GET(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            if self._is_demo_path(path):
                self._send_demo(path[len("/api/demo") :])
                return

            if path == "/demo" or path.startswith("/demo/"):
                self._serve_static("index.html")
                return

            if path == "/health":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "service": "fluid-board",
                        "version": __version__,
                        "mock": app.mock_mode,
                        "auth_configured": app.auth.configured,
                    },
                )
                return

            if path == "/api/auth/me":
                sess = self._session()
                if sess is None:
                    self._send_json(401, {"authenticated": False, "auth_configured": app.auth.configured})
                    return
                self._send_json(
                    200,
                    {
                        "authenticated": True,
                        "user": sess["u"],
                        "role": sess["r"],
                        "csrf": sess["csrf"],
                        "mock": app.mock_mode,
                    },
                )
                return

            if path == "/api/settings":
                if self._require_auth() is None:
                    return
                self._send_json(200, app.store.get_settings())
                return

            if path == "/api/audit":
                if self._require_auth() is None:
                    return
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                limit = int((qs.get("limit") or ["200"])[0])
                self._send_json(200, {"entries": app.store.list_audit(limit=limit)})
                return

            if path.startswith("/api/v1"):
                sess = self._require_auth()
                if sess is None:
                    return
                self._proxy_v1("GET", sess)
                return

            self._serve_static(path)

        def do_POST(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            if self._is_demo_path(path):
                self._reject_demo_write()
                return
            try:
                body = self._read_json()
            except (json.JSONDecodeError, ValueError) as exc:
                self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/auth/login":
                if not app.auth.configured:
                    self._send_json(
                        503,
                        {"error": "FLUID_BOARD_ADMIN_PASSWORD not configured on server"},
                    )
                    return
                ip = self._client_ip()
                allowed, retry_after = app.auth.check_rate_limit(ip)
                if not allowed:
                    self._send_json(
                        429,
                        {"error": f"too many login attempts; retry in {retry_after}s"},
                        extra_headers={"Retry-After": str(retry_after)},
                    )
                    return
                username = str(body.get("username") or "").strip()
                password = str(body.get("password") or "")
                user = app.auth.verify_credentials(username, password)
                if user is None:
                    app.auth.record_failure(ip)
                    app.store.append_audit(
                        user=username or "anonymous",
                        role="none",
                        method="POST",
                        path=path,
                        op="auth.login",
                        status=401,
                    )
                    self._send_json(401, {"error": "invalid credentials"})
                    return
                app.auth.clear_failures(ip)
                token, sess = app.auth.issue_token(user)
                app.store.append_audit(
                    user=user.username,
                    role=user.role,
                    method="POST",
                    path=path,
                    op="auth.login",
                    status=200,
                )
                secure_flag = "; Secure" if self._is_https() else ""
                cookie = f"{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Strict{secure_flag}"
                self._send_json(
                    200,
                    {
                        "authenticated": True,
                        "user": user.username,
                        "role": user.role,
                        "csrf": sess["csrf"],
                    },
                    extra_headers={"Set-Cookie": cookie},
                )
                return

            if path == "/api/auth/logout":
                sess = self._session()
                if sess:
                    app.store.append_audit(
                        user=sess["u"],
                        role=sess["r"],
                        method="POST",
                        path=path,
                        op="auth.logout",
                        status=200,
                    )
                secure_flag = "; Secure" if self._is_https() else ""
                cookie = f"{COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict{secure_flag}"
                self._send_json(200, {"ok": True}, extra_headers={"Set-Cookie": cookie})
                return

            if path.startswith("/api/v1"):
                sess = self._require_auth(admin=True, check_csrf=True)
                if sess is None:
                    return
                self._proxy_v1("POST", sess, body)
                return

            self._send_json(404, {"error": "not found"})

        def do_PUT(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            if self._is_demo_path(path):
                self._reject_demo_write()
                return
            try:
                body = self._read_json()
            except (json.JSONDecodeError, ValueError) as exc:
                self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/settings":
                sess = self._require_auth(admin=True, check_csrf=True)
                if sess is None:
                    return
                updated = app.store.update_settings(body)
                app.store.append_audit(
                    user=sess["u"],
                    role=sess["r"],
                    method="PUT",
                    path=path,
                    op="settings.update",
                    status=200,
                    params=body,
                )
                self._send_json(200, updated)
                return

            self._send_json(404, {"error": "not found"})

        def do_DELETE(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            if self._is_demo_path(path):
                self._reject_demo_write()
                return
            self._send_json(404, {"error": "not found"})

        do_PATCH = do_DELETE

    return Handler


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fluid Board BFF & Web UI")
    parser.add_argument("--host", default=os.environ.get("FLUID_BOARD_HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("FLUID_BOARD_PORT", "8080")))
    parser.add_argument("--www", default=os.environ.get("FLUID_BOARD_WWW", ""))
    parser.add_argument("--data-dir", default=os.environ.get("FLUID_BOARD_DATA_DIR", "/tmp/fluid-board-data"))
    parser.add_argument("--api-sock", default=os.environ.get("FLUID_API_SOCK", "/run/fluid/api.sock"))
    parser.add_argument("--api-url", default=os.environ.get("FLUID_API_URL", ""))
    parser.add_argument("--mock", action="store_true", default=os.environ.get("FLUID_BOARD_MOCK", "") == "1")
    args = parser.parse_args(argv)

    www_dir = Path(args.www) if args.www else Path(__file__).resolve().parents[2] / "www"
    if not www_dir.is_dir():
        www_dir = Path("/app/www")

    mock_mode = bool(args.mock)
    if not mock_mode and not args.api_url and not Path(args.api_sock).exists():
        print(
            f"[fluid-board] WARNING: {args.api_sock} not found (starting in live mode; "
            "pass --mock for standalone development)",
            file=sys.stderr,
        )

    auth = AuthManager.from_env(allow_mock_default=mock_mode)
    app = BoardApp(
        www_dir=www_dir,
        data_dir=Path(args.data_dir),
        auth=auth,
        api_sock=args.api_sock,
        api_url=args.api_url,
        fluid_token=os.environ.get("FLUID_DEPLOY_TOKEN", "").strip(),
        mock_mode=mock_mode,
    )
    server = ThreadingHTTPServer((args.host, args.port), make_handler(app))
    print(f"[fluid-board] listening on http://{args.host}:{args.port} (mock={mock_mode})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
