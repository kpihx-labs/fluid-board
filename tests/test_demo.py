#!/usr/bin/env python3
"""Tests for the public read-only /demo preview (auth-free, write-forbidden)."""

from __future__ import annotations

import http.client
import json
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fluid_board.auth import AuthManager
from fluid_board.server import BoardApp, make_handler


class TestDemoPreview(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(__file__).resolve().parents[1]
        self.www = root / "www"
        self.data = Path(self.tmp.name) / "data"
        # Live-mode-like app (mock_mode=False) to prove /demo never relies on
        # --mock or on a live fluid daemon.
        self.auth = AuthManager(
            admin_user="admin",
            admin_password="secret-admin-password",
            viewer_user="viewer",
            viewer_password="secret-viewer-password",
            session_secret="test-secret-key",
        )
        self.app = BoardApp(
            www_dir=self.www,
            data_dir=self.data,
            auth=self.auth,
            api_sock=str(Path(self.tmp.name) / "missing.sock"),
            mock_mode=False,
        )
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.app))
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def _req(
        self,
        method: str,
        path: str,
        body: dict | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict | str, dict[str, str]]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        hdrs = dict(headers or {})
        raw = None
        if body is not None:
            raw = json.dumps(body).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        conn.request(method, path, body=raw, headers=hdrs)
        resp = conn.getresponse()
        data = resp.read().decode("utf-8", errors="replace")
        resp_hdrs = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()
        try:
            parsed: dict | str = json.loads(data)
        except Exception:
            parsed = data
        return resp.status, parsed, resp_hdrs

    def test_demo_html_unauthenticated(self) -> None:
        for path in ("/demo", "/demo/", "/demo/stacks"):
            code, body, hdrs = self._req("GET", path)
            self.assertEqual(code, 200, path)
            self.assertIsInstance(body, str)
            self.assertIn("/app.js", body)
            self.assertIn("text/html", hdrs["content-type"])

    def test_demo_api_read_only_endpoints(self) -> None:
        expected = {
            "/api/demo/infras": "infras",
            "/api/demo/stacks": "stacks",
            "/api/demo/ops": "ops",
            "/api/demo/leases": "held",
            "/api/demo/containers": "containers",
            "/api/demo/peers": "peers",
            "/api/demo/replication": "continuous",
            "/api/demo/backups": "files",
            "/api/demo/ci/contracts": "contracts",
            "/api/demo/notify/status": "configured",
            "/api/demo/notify/feed": "events",
            "/api/demo/jobs": "jobs",
            "/api/demo/config/fluid.jsonc": "content",
            "/api/demo/settings": "refresh_sec",
            "/api/demo/audit": "entries",
        }
        for path, key in expected.items():
            code, data, _ = self._req("GET", path)
            self.assertEqual(code, 200, path)
            self.assertIn(key, data, path)

        code, infras, _ = self._req("GET", "/api/demo/infras")
        self.assertGreaterEqual(len(infras["infras"]), 2)
        self.assertIn("metrics", infras["infras"][0])

        code, stacks, _ = self._req("GET", "/api/demo/stacks")
        self.assertGreaterEqual(len(stacks["stacks"]), 3)
        for stack in stacks["stacks"]:
            self.assertTrue(stack["carriers"])
            self.assertTrue(stack["holder"])

    def test_demo_api_rejects_writes_and_writes_no_audit(self) -> None:
        for method, path, body in (
            ("POST", "/api/demo/ops/reload", {}),
            ("POST", "/api/demo/ops/move?infra=node-beta", {"params": {}}),
            ("PUT", "/api/demo/settings", {"theme": "light"}),
            ("DELETE", "/api/demo/stacks/fluid", None),
            ("PATCH", "/api/demo/ops/auto", {"action": "off"}),
        ):
            code, data, hdrs = self._req(method, path, body)
            self.assertEqual(code, 405, f"{method} {path}")
            self.assertEqual(hdrs["allow"], "GET")
            self.assertIn("read-only", data["error"])

        # Demo calls must not mutate the audit log or mock state.
        code, audit, _ = self._req("GET", "/api/demo/audit")
        self.assertEqual(code, 200)
        self.assertEqual(audit["entries"], [])
        self.assertFalse((self.data / "audit.jsonl").exists())
        code, jobs, _ = self._req("GET", "/api/demo/jobs")
        self.assertEqual(jobs["jobs"], [])

    def test_authenticated_routes_remain_protected(self) -> None:
        for method, path in (
            ("GET", "/api/v1/infras"),
            ("GET", "/api/settings"),
            ("PUT", "/api/settings"),
            ("GET", "/api/audit"),
            ("POST", "/api/v1/ops/reload"),
        ):
            code, _, _ = self._req(method, path, {} if method != "GET" else None)
            self.assertEqual(code, 401, f"{method} {path}")

        code, data, hdrs = self._req(
            "POST",
            "/api/auth/login",
            {"username": "admin", "password": "secret-admin-password"},
        )
        self.assertEqual(code, 200)
        cookie = hdrs["set-cookie"].split(";", 1)[0]
        code, _, _ = self._req("POST", "/api/v1/ops/reload", {}, headers={"Cookie": cookie})
        self.assertEqual(code, 403)
        # With valid CSRF the auth gate passes; live-mode app has no daemon socket,
        # so the upstream proxy reports 502 (not 401/403).
        code, _, _ = self._req(
            "POST",
            "/api/v1/ops/reload",
            {},
            headers={"Cookie": cookie, "X-CSRF-Token": data["csrf"]},
        )
        self.assertEqual(code, 502)

    def test_demo_ui_contract(self) -> None:
        js = (self.www / "app.js").read_text(encoding="utf-8")
        css = (self.www / "styles.css").read_text(encoding="utf-8")
        self.assertIn('window.location.pathname.startsWith("/demo")', js)
        self.assertIn("Demo Mode (Read-only) - Sign in for live actions", js)
        self.assertIn('"/api/demo"', js)
        self.assertIn('window.location.assign("/login")', js)
        self.assertIn("installDemoInterceptor", js)
        self.assertIn('document.addEventListener("click"', js)
        self.assertIn(".demo-banner", css)


if __name__ == "__main__":
    unittest.main()
