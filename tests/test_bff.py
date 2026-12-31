#!/usr/bin/env python3
"""Unit tests for Fluid Board Python BFF (auth, CSRF, RBAC, rate limit, audit, mock proxy)."""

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


class TestFluidBoardBFF(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.www = Path(self.tmp.name) / "www"
        self.www.mkdir()
        (self.www / "index.html").write_text("<html><body>ok</body></html>", encoding="utf-8")
        self.data = Path(self.tmp.name) / "data"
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
            mock_mode=True,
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
    ) -> tuple[int, dict, dict[str, str]]:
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
            parsed = json.loads(data)
        except Exception:
            parsed = {"raw": data}
        return resp.status, parsed, resp_hdrs

    def test_health_unauthenticated(self) -> None:
        code, data, _ = self._req("GET", "/health")
        self.assertEqual(code, 200)
        self.assertTrue(data["ok"])
        self.assertTrue(data["auth_configured"])

    def test_api_v1_requires_auth(self) -> None:
        code, _, _ = self._req("GET", "/api/v1/infras")
        self.assertEqual(code, 401)

    def test_login_csrf_mutation_and_audit(self) -> None:
        # Bad password fails
        code, _, _ = self._req("POST", "/api/auth/login", {"username": "admin", "password": "wrong"})
        self.assertEqual(code, 401)

        # Valid login returns session cookie + csrf
        code, data, hdrs = self._req(
            "POST",
            "/api/auth/login",
            {"username": "admin", "password": "secret-admin-password"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(data["role"], "admin")
        cookie = hdrs["set-cookie"].split(";", 1)[0]
        csrf = data["csrf"]

        # GET /api/v1/infras succeeds with cookie
        code, infras, _ = self._req("GET", "/api/v1/infras", headers={"Cookie": cookie})
        self.assertEqual(code, 200)
        self.assertGreaterEqual(len(infras["infras"]), 1)

        # POST /api/v1/ops/reload without CSRF rejected (403)
        code, _, _ = self._req("POST", "/api/v1/ops/reload", {}, headers={"Cookie": cookie})
        self.assertEqual(code, 403)

        # POST /api/v1/ops/reload with CSRF succeeds (202 job in mock)
        code, res, _ = self._req(
            "POST",
            "/api/v1/ops/reload",
            {},
            headers={"Cookie": cookie, "X-CSRF-Token": csrf},
        )
        self.assertIn(code, (200, 202))

        # Audit log recorded both login and reload
        code, audit, _ = self._req("GET", "/api/audit", headers={"Cookie": cookie})
        self.assertEqual(code, 200)
        ops = [e["op"] for e in audit["entries"]]
        self.assertIn("auth.login", ops)
        self.assertIn("reload", ops)

    def test_viewer_is_read_only(self) -> None:
        code, data, hdrs = self._req(
            "POST",
            "/api/auth/login",
            {"username": "viewer", "password": "secret-viewer-password"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(data["role"], "viewer")
        cookie = hdrs["set-cookie"].split(";", 1)[0]
        csrf = data["csrf"]

        # Viewer can read
        code, _, _ = self._req("GET", "/api/v1/stacks", headers={"Cookie": cookie})
        self.assertEqual(code, 200)

        # Viewer cannot mutate even with valid CSRF
        code, _, _ = self._req(
            "POST",
            "/api/v1/ops/reload",
            {},
            headers={"Cookie": cookie, "X-CSRF-Token": csrf},
        )
        self.assertEqual(code, 403)

    def test_canonical_pi_ui_login_contract(self):
        root = Path(__file__).resolve().parents[1] / "www"
        idx = (root / "index.html").read_text(encoding="utf-8")
        assert 'href="/login.css"' in idx
        js = (root / "app.js").read_text(encoding="utf-8")
        assert 'class="k-login-theme-btn"' in js
        assert '<footer class="k-login-footer">KπX</footer>' in js
        assert '<label for="l-user">Username</label>' in js
        assert '<label for="l-pass">Password</label>' in js
        assert 'id="l-user" name="username" value="admin"' in js
        assert "Admin username" not in js and "Admin password" not in js
        css = (root / "login.css").read_text(encoding="utf-8")
        assert ".k-login-theme-btn" in css and "top: 18px" in css and "right: 18px" in css
        assert ".k-login-footer" in css and "text-align: center" in css


if __name__ == "__main__":
    unittest.main()
