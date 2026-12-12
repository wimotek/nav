GO ?= go
BIN := bin
DATA := ./.data

.PHONY: web build run test tidy clean fmt

web:
	cd web && npm ci --no-audit --no-fund && npm run build

build: web
	$(GO) build -trimpath -ldflags="-s -w" -o $(BIN)/nav ./cmd/nav

run: build
	mkdir -p $(DATA)
	NAV_DATA_DIR=$(DATA) NAV_ADDR=:8443 ./$(BIN)/nav

test:
	$(GO) test ./...

tidy:
	$(GO) mod tidy

fmt:
	$(GO) fmt ./...

clean:
	rm -rf $(BIN) web/dist/assets
