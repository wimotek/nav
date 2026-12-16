# nav — Multi-User Smart Navigation System (Pure Production Package)

`nav` is a lightweight, high-performance multi-user browser homepage and navigation portal engineered with Go (`go:embed`), React + TypeScript + Tailwind CSS, SQLite3/MySQL dual-mode persistence, SMTP email verification, and Redis-with-SQL-Cache automatic fallback.

## Production Isolation
All production source files live inside `nav/` (plus `.github/workflows/public_nav.yml`). Zero simulation/debug helpers are included in this directory.

## Quick Start (Docker Compose)
```bash
cd nav
mkdir -p data certs
docker compose up -d
```

- **Persistent data directory**: `/data` (automatically chowned to `PUID:PGID`, default `1000:1000`).
- **Mounted TLS certificates (Baota / 宝塔 / Let's Encrypt / 1Panel)**:
  - Mount your certificate directory read-only to `/certs:ro`, e.g.:
    `- /www/server/panel/vhost/cert/your-domain.com:/certs:ro`
  - Supports `fullchain.pem`+`privkey.pem`, `fullchain`+`prikey`, `cert.pem`+`key.pem`, `ssl.pem`+`ssl.key`, `server.crt`+`server.key`, custom `*.pem`+`*.key` pairs, or explicit `NAV_TLS_CERT_FILE` / `NAV_TLS_KEY_FILE`.
  - **Root-owned `0600` private keys (like Baota Panel)**: Do not force `user: "1000:1000"` on the container. `nav` reads `/certs` into memory during startup, ensures `/data` ownership, and immediately drops process privileges to `PUID:PGID` (`1000:1000`) before serving requests (no `entrypoint.sh` or `openssl` required).
  - If `/certs` is empty or unmounted, `nav` automatically generates a self-signed X.509 certificate inside `/data/certs`.
- **First-run Setup Wizard**: Activates automatically when `/data` is uninitialized and locks immediately after completion.
