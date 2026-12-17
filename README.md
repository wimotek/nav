# nav — Multi-User Smart Navigation System

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](./LICENSE)

`nav` is a lightweight, high-performance multi-user browser homepage and navigation portal engineered with Go (`go:embed`), React + TypeScript + Tailwind CSS, SQLite3/MySQL dual-mode persistence, SMTP email verification, OIDC SSO, and Redis-with-SQL-Cache automatic fallback.

## Production Isolation
All production source files live inside `nav/` (plus `.github/workflows/public_nav.yml`). Zero simulation/debug helpers are included in this directory.

## Quick Start (Docker Compose)
```bash
cd nav
mkdir -p data certs
docker compose up -d
```

Optional environment variables in `docker-compose.yml` are commented out with `#` and inline explanations—uncomment only the features you need (Redis, OIDC, SMTP, Turnstile, Gemini AI, custom TLS options, etc.).

## Customizing or Disabling Ports
`nav` supports independent HTTP and HTTPS listeners so you can customize either port or disable one completely:

| Variable | Default | Description |
| --- | --- | --- |
| `NAV_HTTP_PORT` | `8080` | HTTP listen port (e.g. `3000`, `80`, or `127.0.0.1:8080`). Set to `off` or `0` to **disable** HTTP. |
| `NAV_HTTPS_PORT` | `8443` | HTTPS listen port (e.g. `9443`, `443`). Set to `off` or `0` to **disable** built-in HTTPS (recommended behind Nginx / Baota / Caddy / Cloudflare Tunnel). |
| `NAV_BIND_HOST` | *(all interfaces)* | Optional bind host such as `127.0.0.1` or `0.0.0.0`. |
| `NAV_HTTP_REDIRECT_HTTPS` | `false` | Set to `true` to redirect HTTP traffic (`308`) to HTTPS when both ports are enabled (`/healthz` stays accessible for healthchecks). |

- At least one of `NAV_HTTP_PORT` or `NAV_HTTPS_PORT` must remain enabled.
- Remember to keep `ports:` in `docker-compose.yml` aligned with your chosen ports (and comment out any disabled port mapping).
- The container healthcheck runs `/usr/local/bin/nav --healthcheck`, which automatically probes whichever port you configured.
- Legacy `NAV_LISTEN_ADDR` and `NAV_DISABLE_TLS=true` remain supported for backward compatibility when `NAV_HTTP_PORT` / `NAV_HTTPS_PORT` are unset.

## Persistence & TLS Certificates
- **Persistent data directory**: `/data` (automatically chowned to `PUID:PGID`, default `1000:1000`).
- **Mounted TLS certificates (Baota / 宝塔 / Let's Encrypt / 1Panel)**:
  - Mount your certificate directory read-only to `/certs:ro`, e.g.:
    `- /www/server/panel/vhost/cert/your-domain.com:/certs:ro`
  - Supports `fullchain.pem`+`privkey.pem`, `fullchain`+`prikey`, `cert.pem`+`key.pem`, `ssl.pem`+`ssl.key`, `server.crt`+`server.key`, custom `*.pem`+`*.key` pairs, or explicit `NAV_TLS_CERT_FILE` / `NAV_TLS_KEY_FILE`.
  - **Root-owned `0600` private keys (like Baota Panel)**: Do not force `user: "1000:1000"` on the container. `nav` reads `/certs` into memory during startup, ensures `/data` ownership, and immediately drops process privileges to `PUID:PGID` (`1000:1000`) before serving requests (no `entrypoint.sh` or `openssl` required).
  - If `/certs` is empty or unmounted (and HTTPS is enabled), `nav` automatically generates a self-signed X.509 certificate inside `/data/certs`. When HTTPS is disabled (`NAV_HTTPS_PORT=off`), TLS initialization is skipped entirely.
- **First-run Setup Wizard**: Activates automatically when `/data` is uninitialized and locks immediately after completion.

## Custom Domain DNS Verification
When users bind a custom domain in the Admin Console and click **验证解析**, the backend automatically checks:
1. Primary **CNAME** record pointing to your `APP_URL` host.
2. Automatic fallback **TXT** verification record (`_nav-verify.<domain>`) for CDN proxy / CNAME-flattening setups (such as Cloudflare orange-cloud proxy).

## Sponsor
If `nav` helps your workflow or team deployment, see [Sponsor.md](./Sponsor.md) to support ongoing development.

## License
This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see the [LICENSE](./LICENSE) file for full details.

- Free for personal, team, and organizational self-hosting.
- Any modified version hosted as a network/SaaS service must make its corresponding source code available under AGPL-3.0.
- For commercial or closed-source licensing inquiries, please contact the maintainers.
