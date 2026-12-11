GO ?= go
BIN := bin
DATA := ./.data

.PHONY: web build build-sim run run-sim test tidy clean fmt

web:
	cd web && npm ci --no-audit --no-fund && npm run build

build: web
	$(GO) build -trimpath -ldflags="-s -w" -o $(BIN)/nav ./cmd/nav

build-sim: web
	$(GO) build -tags sim -trimpath -o $(BIN)/nav-sim ./cmd/nav

run: build
	mkdir -p $(DATA)
	NAV_DATA_DIR=$(DATA) NAV_ADDR=:8443 ./$(BIN)/nav

# NAV_SIM_HTTP_ADDR opens a plaintext preview listener in sim builds only.
# Production binaries ignore it completely (no code path compiled in).
run-sim: build-sim
	mkdir -p $(DATA)
	NAV_DATA_DIR=$(DATA) NAV_ADDR=:8443 NAV_SIM_HTTP_ADDR=:8080 NAV_SIM=1 NAV_SOURCE_DIR=. ./$(BIN)/nav-sim

test:
	$(GO) test ./...

tidy:
	$(GO) mod tidy

fmt:
	$(GO) fmt ./...

clean:
	rm -rf $(BIN) web/dist/assets
