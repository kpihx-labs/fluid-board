# Fluid Board

Authenticated Control Plane BFF & Web UI for Fluid P2P meta-placement.

## Features
- **Authenticated Python BFF** (`scrypt` password hashing, HMAC-signed `HttpOnly; SameSite=Strict` cookies, CSRF protection, login rate limiting, `admin` + `viewer` roles, append-only audit log).
- **100% CLI Parity** via `/api/v1/ops` (placement, release, move wizard with dry-run & named confirmation, async jobs with live SSE log streaming, Syncthing replication, GPG backups, external CI contracts, container lifecycle & logs, centralized Telegram notifications).
- **Sentinel Multi-Infra Telemetry** (CPU, load, RAM Used + Cache + Available breakdown, disk, Docker containers).
- **Standalone Development Mode** (`make dev` runs with `--mock` and zero external dependencies).
- **Public Read-Only Demo** (`/demo` + unauthenticated GET-only `/api/demo/*` backed by an isolated static mock snapshot; all action buttons redirect to `/login`).

## Quick Start (Standalone)
```bash
make test
make dev   # http://127.0.0.1:8080 (mock mode: admin / admin)
```

Open `http://127.0.0.1:8080/demo` for the read-only preview. Authenticated `/api/*`, `/login`, CSRF, and RBAC remain unchanged.

## Configuration
Copy `.env.example` to `.env` and set `FLUID_BOARD_ADMIN_PASSWORD` and `FLUID_BOARD_SESSION_SECRET`.
