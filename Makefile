.PHONY: help tidy build build-capture build-semantic-index build-listening-pull run capture test fmt vet verify qdrant-regression clean

BINARY := bin/server
CAPTURE_BINARY := bin/capture

help:
	@echo "Targets:"
	@echo "  tidy          - go mod tidy"
	@echo "  build         - compile the server to $(BINARY)"
	@echo "  build-capture - compile the capture CLI to $(CAPTURE_BINARY)"
	@echo "  build-semantic-index - compile the semantic-index operator CLI to bin/semantic-index"
	@echo "  build-listening-pull - compile the Daily Listening pull operator CLI to bin/listening-pull"
	@echo "  run           - run the server"
	@echo "  capture       - run the capture CLI (pass args via ARGS=...)"
	@echo "  test          - run all tests"
	@echo "  fmt           - format all Go files"
	@echo "  vet           - run go vet"
	@echo "  verify        - run non-mutating release verification (starts no containers)"
	@echo "  qdrant-regression - run the real-Qdrant integration suite in a disposable"
	@echo "                  pinned Qdrant container (needs Docker), or against"
	@echo "                  QDRANT_REGRESSION_ARGS=\"--endpoint URL\"; see docs/SEMANTIC_SEARCH.md"
	@echo "  clean         - remove build artifacts"

tidy:
	go mod tidy

build:
	go build -o $(BINARY) ./cmd/server

build-capture:
	go build -o $(CAPTURE_BINARY) ./cmd/capture

build-semantic-index:
	go build -o bin/semantic-index ./cmd/semantic-index

build-listening-pull:
	go build -o bin/listening-pull ./cmd/listening-pull

run:
	go run ./cmd/server

# Example: make capture ARGS="-file examples/captures/manual-example.json"
capture:
	go run ./cmd/capture $(ARGS)

test:
	go test ./...

fmt:
	gofmt -w .

vet:
	go vet ./...

verify:
	@files="$$(gofmt -l .)"; \
	if [ -n "$$files" ]; then \
		echo "Go files need formatting:"; \
		echo "$$files"; \
		exit 1; \
	fi
	python3 -B scripts/ci/doc_facts.py check
	go test ./...
	go vet ./...
	@set -e; verify_dir="$$(mktemp -d)"; \
	trap 'rm -rf "$$verify_dir"' EXIT; \
	go build -o "$$verify_dir/server" ./cmd/server; \
	go build -o "$$verify_dir/capture" ./cmd/capture; \
	go build -o "$$verify_dir/semantic-index" ./cmd/semantic-index; \
	go build -o "$$verify_dir/listening-pull" ./cmd/listening-pull; \
	go build -o "$$verify_dir/history-export" ./cmd/history-export; \
	go build -o "$$verify_dir/obsidian-export" ./cmd/obsidian-export; \
	go build -o "$$verify_dir/extraction-render" ./cmd/extraction-render; \
	go build -o "$$verify_dir/flh-migrate" ./cmd/flh-migrate
	@test -d web/node_modules || { \
		echo "web/node_modules is missing; run 'cd web && npm ci' first"; \
		exit 1; \
	}
	cd web && npm run typecheck
	cd web && npm test
	cd web && npm run build

# Real-Qdrant regression (FLH-046). Not part of verify: it needs Docker or a
# running Qdrant, and it never starts anything unless invoked explicitly.
qdrant-regression:
	python3 -B scripts/ci/flh046/qdrant_regression.py $(QDRANT_REGRESSION_ARGS)

clean:
	rm -rf bin
