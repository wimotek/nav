# syntax=docker/dockerfile:1.7
# Multi-stage build: frontend is compiled first so go:embed can inline it.
# Build context is the `nav/` directory.

FROM node:22-alpine AS frontend
WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM golang:1.27-alpine AS backend
WORKDIR /src
RUN apk add --no-cache git ca-certificates
COPY --from=frontend /web/dist /src/web/dist
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG TARGETOS=linux
ARG TARGETARCH=amd64
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/nav ./cmd/nav \
 && CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -tags sim -trimpath -ldflags="-s -w" -o /out/nav-sim ./cmd/nav

FROM alpine:3.21 AS runtime
# mariadb-client supplies mysqldump/mariadb-dump for real MySQL backups.
RUN apk add --no-cache ca-certificates tzdata mariadb-client \
 && addgroup -S -g 1000 nav && adduser -S -u 1000 -G nav -h /data nav \
 && mkdir -p /data /certs && chown -R nav:nav /data
COPY --from=backend /out/nav /usr/local/bin/nav
COPY deploy/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
ENV NAV_DATA_DIR=/data NAV_CERT_DIR=/certs NAV_ADDR=:8443
VOLUME ["/data", "/certs"]
USER 1000:1000
EXPOSE 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget --no-check-certificate -q -O /dev/null https://127.0.0.1:8443/api/health || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

# Debug-only image. Never used by the production tag.
FROM alpine:3.21 AS runtime-sim
RUN apk add --no-cache ca-certificates tzdata zip mariadb-client \
 && addgroup -S -g 1000 nav && adduser -S -u 1000 -G nav -h /data nav \
 && mkdir -p /data /certs /srv/nav-source && chown -R nav:nav /data
COPY --from=backend /out/nav-sim /usr/local/bin/nav
COPY --from=backend /src /srv/nav-source
COPY deploy/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
ENV NAV_DATA_DIR=/data NAV_CERT_DIR=/certs NAV_ADDR=:8443 NAV_SIM=1 NAV_SOURCE_DIR=/srv/nav-source
USER 1000:1000
EXPOSE 8443
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
