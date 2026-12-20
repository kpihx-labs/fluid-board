"""Persistent settings store and append-only audit log for Fluid Board."""

from __future__ import annotations

import json
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

DEFAULT_SETTINGS: dict[str, Any] = {
    "theme": "system",  # light | dark | system
    "density": "compact",  # compact | normal
    "refresh_sec": 5,
    "notifications_enabled": True,
}

SENSITIVE_KEYS = frozenset({"password", "token", "secret", "passphrase", "authorization"})


def _redact_obj(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {
            k: ("[REDACTED]" if str(k).lower() in SENSITIVE_KEYS else _redact_obj(v))
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [_redact_obj(v) for v in obj]
    return obj


class BoardStore:
    def __init__(self, data_dir: Path) -> None:
        self._dir = data_dir
        self._dir.mkdir(parents=True, exist_ok=True)
        self._settings_path = self._dir / "settings.json"
        self._audit_path = self._dir / "audit.jsonl"
        self._lock = threading.Lock()

    def get_settings(self) -> dict[str, Any]:
        with self._lock:
            out = dict(DEFAULT_SETTINGS)
            if self._settings_path.is_file():
                try:
                    loaded = json.loads(self._settings_path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        out.update(loaded)
                except (OSError, json.JSONDecodeError):
                    pass
            return out

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            cur = dict(DEFAULT_SETTINGS)
            if self._settings_path.is_file():
                try:
                    loaded = json.loads(self._settings_path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        cur.update(loaded)
                except (OSError, json.JSONDecodeError):
                    pass
            if "theme" in patch and patch["theme"] in ("light", "dark", "system"):
                cur["theme"] = patch["theme"]
            if "density" in patch and patch["density"] in ("compact", "normal"):
                cur["density"] = patch["density"]
            if "refresh_sec" in patch:
                try:
                    cur["refresh_sec"] = max(2, min(60, int(patch["refresh_sec"])))
                except (TypeError, ValueError):
                    pass
            if "notifications_enabled" in patch:
                cur["notifications_enabled"] = bool(patch["notifications_enabled"])
            tmp = self._settings_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(cur, indent=2) + "\n", encoding="utf-8")
            tmp.replace(self._settings_path)
            return cur

    def append_audit(
        self,
        *,
        user: str,
        role: str,
        method: str,
        path: str,
        op: str = "",
        infra: str = "",
        status: int = 200,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        entry = {
            "ts": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "user": user,
            "role": role,
            "method": method,
            "path": path,
            "op": op,
            "infra": infra,
            "status": status,
            "params": _redact_obj(params or {}),
        }
        line = json.dumps(entry, separators=(",", ":")) + "\n"
        with self._lock:
            with self._audit_path.open("a", encoding="utf-8") as fh:
                fh.write(line)
        return entry

    def list_audit(self, limit: int = 200) -> list[dict[str, Any]]:
        limit = max(1, min(1000, limit))
        with self._lock:
            if not self._audit_path.is_file():
                return []
            lines = self._audit_path.read_text(encoding="utf-8").splitlines()
        items: list[dict[str, Any]] = []
        for raw in reversed(lines[-limit:]):
            try:
                items.append(json.loads(raw))
            except json.JSONDecodeError:
                continue
        return items
