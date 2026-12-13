#!/bin/sh
set -eu

DATA_DIR="${NAV_DATA_DIR:-/data}"
RO_CERTS_DIR="${NAV_CERTS_DIR:-/certs}"
FALLBACK_CERTS_DIR="${DATA_DIR}/certs"

mkdir -p "${DATA_DIR}" "${FALLBACK_CERTS_DIR}"

has_mounted_cert() {
  if [ -s "${RO_CERTS_DIR}/fullchain.pem" ] && [ -s "${RO_CERTS_DIR}/privkey.pem" ]; then
    return 0
  fi
  if [ -s "${RO_CERTS_DIR}/fullchain" ] && [ -s "${RO_CERTS_DIR}/prikey" ]; then
    return 0
  fi
  return 1
}

# Respect read-only /certs mount: never attempt to write into /certs.
# If /certs is unmounted or empty, generate a self-signed certificate inside writable /data/certs.
if has_mounted_cert; then
  echo "[nav] Using mounted TLS certificates from ${RO_CERTS_DIR} (read-only)."
else
  if [ ! -s "${FALLBACK_CERTS_DIR}/fullchain.pem" ] || [ ! -s "${FALLBACK_CERTS_DIR}/privkey.pem" ]; then
    echo "[nav] No certificates found in ${RO_CERTS_DIR}; generating self-signed TLS certificate in ${FALLBACK_CERTS_DIR}..."
    openssl req -x509 -newkey rsa:2048 -nodes \
      -keyout "${FALLBACK_CERTS_DIR}/privkey.pem" \
      -out "${FALLBACK_CERTS_DIR}/fullchain.pem" \
      -days 365 \
      -subj "/CN=${NAV_TLS_CN:-nav.local}/O=nav Enterprise Portal" \
      -addext "subjectAltName=DNS:localhost,DNS:${NAV_TLS_CN:-nav.local},IP:127.0.0.1"
    chmod 600 "${FALLBACK_CERTS_DIR}/privkey.pem"
    chmod 644 "${FALLBACK_CERTS_DIR}/fullchain.pem"
  fi
fi

exec /usr/local/bin/nav "$@"
