# syntax=docker/dockerfile:1.7

# ==========================================
# Stage 1: Build pure production Web UI
# ==========================================
FROM node:22-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit; else npm install --no-audit; fi
COPY web/ ./
RUN npm run build

# ==========================================
# Stage 2: Build static Go binary with go:embed
# ==========================================
FROM golang:1.24-alpine AS go-builder
WORKDIR /src
COPY go.mod go.sum* ./
COPY main.go ./
COPY internal/ ./internal/
COPY --from=web-builder /src/web/dist ./web/dist
RUN go mod tidy && go mod download
RUN CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} \
    go build -trimpath -ldflags="-s -w" -o /out/nav .

# ==========================================
# Stage 3: Minimal hardened runtime with in-process privilege drop
# ==========================================
FROM alpine:3.21 AS runtime
RUN apk add --no-cache ca-certificates tzdata && \
    addgroup -g 1000 nav && \
    adduser -u 1000 -G nav -D -H nav && \
    mkdir -p /data /certs && \
    chown -R nav:nav /data && \
    chmod 755 /certs

COPY --from=go-builder /out/nav /usr/local/bin/nav
RUN chmod +x /usr/local/bin/nav

# Note: The container starts as root briefly ONLY to read root-owned read-only
# mounted TLS certificates (e.g. Baota /www/server/panel/vhost/cert/<domain>:ro
# with 0600 privkey.pem) into memory and ensure /data ownership, then immediately
# drops process privileges to PUID:PGID (default 1000:1000) before opening DB/HTTP.
ENV PUID=1000 \
    PGID=1000 \
    NAV_DATA_DIR=/data \
    NAV_CERTS_DIR=/certs \
    NAV_LISTEN_ADDR=:8443 \
    NAV_DB_DRIVER=sqlite3 \
    NAV_ALLOW_LAN_PROBE=false

VOLUME ["/data"]
EXPOSE 8443

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- --no-check-certificate https://127.0.0.1:8443/healthz || exit 1

ENTRYPOINT ["/usr/local/bin/nav"]
