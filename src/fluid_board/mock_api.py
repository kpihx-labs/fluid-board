"""Standalone mock Fluid API backend for local development without a live cluster."""

from __future__ import annotations

import time
import uuid
from datetime import UTC, datetime
from typing import Any


def _utc_now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class MockFluidBackend:
    def __init__(self) -> None:
        self.auto_enabled = True
        self.jobs: list[dict[str, Any]] = []
        self.stacks = [
            {
                "name": "fluid",
                "placement": "replicated",
                "carriers": ["node-alpha", "node-beta"],
                "backup": False,
                "replication": {"mode": "native"},
                "holder": "node-alpha",
                "epoch": 4,
                "status": "replicated",
                "external": False,
                "public_url": "",
            },
            {
                "name": "traefik",
                "placement": "replicated",
                "carriers": ["node-alpha", "node-beta", "node-edge"],
                "backup": False,
                "replication": {"mode": "native"},
                "holder": "node-alpha",
                "epoch": 7,
                "status": "replicated",
                "external": False,
                "public_url": "https://traefik.example.com",
            },
            {
                "name": "postgres",
                "placement": "single-writer",
                "carriers": ["node-alpha", "node-beta"],
                "backup": True,
                "backup_method": "pg-dump",
                "replication": {"mode": "snapshot"},
                "holder": "node-alpha",
                "epoch": 12,
                "status": "running",
                "external": False,
                "public_url": "",
            },
            {
                "name": "nextcloud",
                "placement": "single-writer",
                "carriers": ["node-alpha", "node-beta"],
                "backup": True,
                "backup_method": "paths",
                "replication": {"mode": "continuous"},
                "holder": "node-alpha",
                "epoch": 3,
                "status": "running",
                "external": False,
                "public_url": "https://cloud.example.com",
            },
        ]

    def handle_get(self, sub: str) -> tuple[int, dict[str, Any]]:
        if sub == "/ops":
            return 200, {
                "identity": "node-alpha",
                "ops": [
                    {"name": "status", "group": "status", "summary": "Inspect status", "mutating": False, "danger": "safe", "kind": "sync"},
                    {"name": "place", "group": "place", "summary": "Place stack", "mutating": True, "danger": "confirm", "kind": "job"},
                    {"name": "release", "group": "release", "summary": "Release stack", "mutating": True, "danger": "destructive", "kind": "job"},
                    {"name": "move", "group": "place", "summary": "Move stack between infras", "mutating": True, "danger": "destructive", "kind": "job"},
                    {"name": "watch", "group": "watch", "summary": "One-shot watch sweep", "mutating": True, "danger": "safe", "kind": "job"},
                    {"name": "auto", "group": "auto", "summary": "Toggle auto-failover", "mutating": True, "danger": "confirm", "kind": "sync"},
                    {"name": "deploy", "group": "deploy", "summary": "Trigger deploy", "mutating": True, "danger": "confirm", "kind": "job"},
                    {"name": "reload", "group": "reload", "summary": "Reload mesh config", "mutating": True, "danger": "safe", "kind": "sync"},
                    {"name": "snapshot", "group": "snapshot", "summary": "Push snapshot", "mutating": True, "danger": "confirm", "kind": "job"},
                    {"name": "backup", "group": "backup", "summary": "Run GPG backup", "mutating": True, "danger": "confirm", "kind": "job"},
                    {"name": "notify.test", "group": "notify", "summary": "Test Telegram notification", "mutating": True, "danger": "safe", "kind": "sync"},
                ],
            }
        if sub == "/infras":
            return 200, {
                "identity": "node-alpha",
                "timestamp": _utc_now(),
                "infras": [
                    {
                        "name": "node-alpha",
                        "magicdns": "node-alpha.ts.net",
                        "tailscale_ips": ["100.64.0.10"],
                        "self": True,
                        "reachable": True,
                        "metrics": {
                            "cpu_pct": 14.2,
                            "cpu_cores": 4,
                            "load_avg": [0.42, 0.38, 0.31],
                            "uptime_sec": 84200,
                            "memory": {
                                "total_mb": 9932.8,
                                "used_mb": 2457.6,
                                "cache_mb": 2662.4,
                                "free_mb": 4812.8,
                                "available_mb": 7475.2,
                                "usage_pct": 24.7,
                            },
                            "disk": {"path": "/", "total_gb": 80.0, "used_gb": 22.4, "free_gb": 57.6, "usage_pct": 28.0},
                            "docker": {"running": 12, "total": 12},
                        },
                    },
                    {
                        "name": "node-beta",
                        "magicdns": "node-beta.ts.net",
                        "tailscale_ips": ["100.64.0.11"],
                        "self": False,
                        "reachable": True,
                        "metrics": {
                            "cpu_pct": 8.5,
                            "cpu_cores": 8,
                            "load_avg": [0.21, 0.19, 0.15],
                            "uptime_sec": 192400,
                            "memory": {
                                "total_mb": 16384.0,
                                "used_mb": 4120.0,
                                "cache_mb": 3200.0,
                                "free_mb": 9064.0,
                                "available_mb": 12264.0,
                                "usage_pct": 25.1,
                            },
                            "disk": {"path": "/", "total_gb": 250.0, "used_gb": 64.0, "free_gb": 186.0, "usage_pct": 25.6},
                            "docker": {"running": 4, "total": 5},
                        },
                    },
                ],
            }
        if sub == "/stacks":
            return 200, {"identity": "node-alpha", "stacks": self.stacks, "count": len(self.stacks)}
        if sub == "/leases":
            return 200, {
                "identity": "node-alpha",
                "auto_enabled": self.auto_enabled,
                "held": {
                    s["name"]: {"holder": s["holder"], "epoch": s["epoch"], "status": s["status"], "timestamp": _utc_now()}
                    for s in self.stacks
                },
                "signals": {},
            }
        if sub == "/peers":
            return 200, {
                "identity": "node-alpha",
                "peers": [
                    {"name": "node-alpha", "magicdns": "node-alpha.ts.net", "tailscale_ips": ["100.64.0.10"], "self": True},
                    {"name": "node-beta", "magicdns": "node-beta.ts.net", "tailscale_ips": ["100.64.0.11"], "self": False},
                ],
            }
        if sub == "/containers":
            return 200, {
                "identity": "node-alpha",
                "count": 3,
                "containers": [
                    {"id": "a1b2c3d4e5f6", "name": "fluid", "image": "fluid-api:local", "state": "running", "status": "Up 23 hours (healthy)", "project": "fluid", "service": "fluid"},
                    {"id": "b2c3d4e5f6a1", "name": "traefik", "image": "traefik:v3", "state": "running", "status": "Up 23 hours (healthy)", "project": "traefik", "service": "traefik"},
                    {"id": "c3d4e5f6a1b2", "name": "postgres", "image": "postgres:16-alpine", "state": "running", "status": "Up 23 hours (healthy)", "project": "postgres", "service": "postgres"},
                ],
            }
        if sub.startswith("/containers/") and sub.endswith("/logs"):
            cname = sub[len("/containers/") : -len("/logs")]
            return 200, {"identity": "node-alpha", "container": cname, "logs": f"{_utc_now()} [{cname}] ready (mock)\n"}
        if sub == "/replication":
            return 200, {"identity": "node-alpha", "continuous": [{"service": "nextcloud", "mode": "sendonly", "state": "idle", "synced_pct": 100.0}], "snapshot_cfg": {"interval_sec": 300, "keep": 2}}
        if sub == "/backups":
            return 200, {"identity": "node-alpha", "enabled": True, "interval_sec": 86400, "keep": 2, "gpg_enabled": True, "rclone_enabled": True, "dir": "/var/lib/fluid/backups", "files": [{"name": "postgres-latest.sql.gpg", "size_bytes": 1482910, "modified_at": _utc_now()}]}
        if sub == "/ci/contracts":
            return 200, {"identity": "node-alpha", "contracts": [{"name": "fluid-board", "carriers": ["node-alpha", "node-beta"], "placement": "replicated"}]}
        if sub == "/notify/status":
            return 200, {"identity": "node-alpha", "configured": False, "token_present": False, "chat_id_present": False, "chat_id_hint": ""}
        if sub == "/notify/feed":
            return 200, {"identity": "node-alpha", "events": []}
        if sub == "/jobs":
            return 200, {"identity": "node-alpha", "jobs": list(reversed(self.jobs))}
        if sub.startswith("/jobs/"):
            jid = sub[len("/jobs/") :]
            for j in self.jobs:
                if j["id"] == jid:
                    return 200, j
            return 404, {"error": "job not found"}
        if sub.startswith("/config/"):
            return 200, {"identity": "node-alpha", "file": sub[len("/config/") :], "content": "{\n  \"mock\": true\n}\n"}
        return 404, {"error": f"mock route not found: {sub}"}

    def handle_post(self, sub: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if sub.startswith("/ops/"):
            op = sub[len("/ops/") :]
            if op == "auto":
                act = str(body.get("action") or "status")
                if act in ("on", "off"):
                    self.auto_enabled = act == "on"
                return 200, {"ok": True, "op": op, "auto_enabled": self.auto_enabled}
            if op == "notify.test":
                return 200, {"ok": True, "op": op, "mock": True, "sent_chunks": 1}
            job = {
                "id": f"job-{uuid.uuid4().hex[:10]}",
                "op": op,
                "infra": str(body.get("infra") or "node-alpha"),
                "params": body,
                "status": "succeeded",
                "created_at": _utc_now(),
                "started_at": _utc_now(),
                "finished_at": _utc_now(),
                "rc": 0,
                "log_count": 2,
                "logs": [
                    {"ts": _utc_now(), "stream": "meta", "line": f"mock executing {op}"},
                    {"ts": _utc_now(), "stream": "stdout", "line": f"mock {op} completed OK"},
                ],
            }
            self.jobs.append(job)
            return 202, {"job": job}
        if sub.startswith("/containers/"):
            return 200, {"ok": True, "mock": True}
        if sub == "/notify/test":
            return 200, {"ok": True, "mock": True, "sent_chunks": 1}
        return 404, {"error": f"mock POST not found: {sub}"}
