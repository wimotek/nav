# nav — Enterprise Navigation System (Pure Production Package)

`nav` is a commercial, lightweight, high-performance SME browser homepage and navigation portal engineered with Go (`go:embed`), React + TypeScript + Tailwind CSS, SQLite3/MySQL dual-mode persistence, and Redis-with-SQL-Cache automatic fallback.

## Production Isolation
All production source files live inside `nav/` (plus `.github/workflows/public_nav.yml`). Zero simulation/debug helpers are included in this directory.

## Quick Start (Docker Compose)
```bash
cd nav
mkdir -p data certs
docker compose up -d
```

- Persistent data directory: `/data` (owned by non-root user `nav` uid `1000`).
- TLS certificate directory: `/certs:ro` (supports `fullchain.pem`/`privkey.pem` or `fullchain`/`prikey`). If empty or unmounted, `entrypoint.sh` automatically generates a self-signed certificate inside `/data/certs`.
- First-run Setup Wizard activates automatically when `/data` is uninitialized and locks immediately after completion.
