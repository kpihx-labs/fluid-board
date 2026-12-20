"""Authentication, signed sessions, CSRF tokens, RBAC, and login rate limiting."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Any

COOKIE_NAME = "fluid_session"
SESSION_TTL_SEC = 12 * 3600  # 12 hours
RATE_WINDOW_SEC = 60.0
RATE_MAX_ATTEMPTS = 8


@dataclass(frozen=True)
class UserAccount:
    username: str
    role: str  # "admin" | "viewer"
    salt: bytes
    pwd_hash: bytes


def _hash_password(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=2**14,
        r=8,
        p=1,
        dklen=32,
    )


class AuthManager:
    """In-memory scrypt user verifier + stateless HMAC-SHA256 session cookies."""

    def __init__(
        self,
        *,
        admin_user: str,
        admin_password: str,
        viewer_user: str = "",
        viewer_password: str = "",
        session_secret: str = "",
    ) -> None:
        self._secret = (session_secret or secrets.token_hex(32)).encode("utf-8")
        self._users: dict[str, UserAccount] = {}
        self._auth_configured = bool(admin_user and admin_password)
        if self._auth_configured:
            salt = secrets.token_bytes(16)
            self._users[admin_user] = UserAccount(
                username=admin_user,
                role="admin",
                salt=salt,
                pwd_hash=_hash_password(admin_password, salt),
            )
        if viewer_user and viewer_password:
            salt = secrets.token_bytes(16)
            self._users[viewer_user] = UserAccount(
                username=viewer_user,
                role="viewer",
                salt=salt,
                pwd_hash=_hash_password(viewer_password, salt),
            )
        self._rate_lock = threading.Lock()
        self._attempts: dict[str, list[float]] = {}

    @property
    def configured(self) -> bool:
        return self._auth_configured

    def check_rate_limit(self, client_ip: str) -> tuple[bool, int]:
        now = time.monotonic()
        with self._rate_lock:
            hist = [t for t in self._attempts.get(client_ip, []) if now - t < RATE_WINDOW_SEC]
            self._attempts[client_ip] = hist
            if len(hist) >= RATE_MAX_ATTEMPTS:
                retry_after = max(1, int(RATE_WINDOW_SEC - (now - hist[0])))
                return False, retry_after
            return True, 0

    def record_failure(self, client_ip: str) -> None:
        now = time.monotonic()
        with self._rate_lock:
            hist = [t for t in self._attempts.get(client_ip, []) if now - t < RATE_WINDOW_SEC]
            hist.append(now)
            self._attempts[client_ip] = hist

    def clear_failures(self, client_ip: str) -> None:
        with self._rate_lock:
            self._attempts.pop(client_ip, None)

    def verify_credentials(self, username: str, password: str) -> UserAccount | None:
        acc = self._users.get(username)
        if acc is None:
            # Constant-time dummy work to avoid username timing oracle
            _hash_password(password or "dummy", b"\x00" * 16)
            return None
        candidate = _hash_password(password, acc.salt)
        if hmac.compare_digest(candidate, acc.pwd_hash):
            return acc
        return None

    def issue_token(self, user: UserAccount) -> tuple[str, dict[str, Any]]:
        now = int(time.time())
        session = {
            "u": user.username,
            "r": user.role,
            "csrf": secrets.token_urlsafe(24),
            "iat": now,
            "exp": now + SESSION_TTL_SEC,
        }
        raw = json.dumps(session, separators=(",", ":")).encode("utf-8")
        b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
        sig = hmac.new(self._secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
        return f"{b64}.{sig}", session

    def verify_token(self, token: str) -> dict[str, Any] | None:
        if not token or "." not in token:
            return None
        b64, sig = token.rsplit(".", 1)
        expected = hmac.new(self._secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        try:
            pad = "=" * ((4 - len(b64) % 4) % 4)
            data = json.loads(base64.urlsafe_b64decode(b64 + pad).decode("utf-8"))
        except Exception:
            return None
        if int(data.get("exp") or 0) < int(time.time()):
            return None
        return data

    @classmethod
    def from_env(cls, *, allow_mock_default: bool = False) -> "AuthManager":
        admin_user = os.environ.get("FLUID_BOARD_ADMIN_USER", "admin").strip() or "admin"
        admin_pwd = os.environ.get("FLUID_BOARD_ADMIN_PASSWORD", "").strip()
        if not admin_pwd and allow_mock_default:
            admin_pwd = "admin"
        viewer_user = os.environ.get("FLUID_BOARD_VIEWER_USER", "").strip()
        viewer_pwd = os.environ.get("FLUID_BOARD_VIEWER_PASSWORD", "").strip()
        secret = os.environ.get("FLUID_BOARD_SESSION_SECRET", "").strip()
        return cls(
            admin_user=admin_user,
            admin_password=admin_pwd,
            viewer_user=viewer_user,
            viewer_password=viewer_pwd,
            session_secret=secret,
        )
