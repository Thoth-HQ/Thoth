.DEFAULT_GOAL := help
SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
BENCH_OUT ?= /tmp/thoth-bench-out
PYTHON := $(if $(wildcard .venv/bin/python),.venv/bin/python,python3)

.PHONY: help dev dev-sim dev-stop check-env fmt sqlc build lint test-backend test-frontend test-studio test-scripts test e2e bench check-all

help: ## List available targets
	@awk -F ':.*## ' '/^[a-z0-9-]+:.*## / {printf "  %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

dev: ## Start local development without a browser
	bash scripts/dev_sim.sh --no-browser

dev-sim: ## Start development with the browser simulator
	bash scripts/dev_sim.sh

dev-stop: ## Stop the development database
	docker compose -f deploy/docker-compose.dev.yml down

check-env: ## Check key names in ENV_FILE against ENV_TEMPLATE
	bash scripts/check_env.sh

fmt: ## Format Go sources
	gofmt -w backend/

sqlc: ## Regenerate Go queries
	cd backend && sqlc generate

build: ## Build the Go backend, frontend and studio
	cd backend && CGO_ENABLED=0 go build ./...
	npm --prefix frontend run build
	npm --prefix studio run build

lint: ## Check Go, TypeScript, dependencies, scripts and Compose
	test -z "$$(gofmt -l backend/)" || { gofmt -l backend/; exit 1; }
	cd backend && golangci-lint run ./...
	cd backend && CGO_ENABLED=0 go build ./...
	npm --prefix frontend run typecheck
	npm --prefix frontend run knip
	npm --prefix studio run typecheck
	for script in scripts/check_env.sh scripts/with_test_db.sh scripts/run_e2e.sh scripts/sync_public.sh \
		deploy/backup.sh deploy/restore_drill.sh deploy/remote_deploy.sh; do bash -n "$$script"; done
	COMPOSE_DISABLE_ENV_FILE=1 docker compose -f deploy/docker-compose.yml config -q
	COMPOSE_DISABLE_ENV_FILE=1 docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.proxy.yml config -q
	git diff --check

test-backend: ## Run Go race and leak checks and reject skipped tests
	scripts/with_test_db.sh bash -c 'cd backend && go test -race -count=1 -p 1 -v ./...' | \
		awk '{print} /^[[:space:]]*--- SKIP:/ {skipped=1} END {if (skipped) {print "Go tests were skipped"; exit 1}}'

test-frontend: ## Run Vitest
	npm --prefix frontend test

test-studio: ## Run Studio Vitest
	npm --prefix studio test

test-scripts: ## Run Python tests including PostgreSQL integration
	scripts/with_test_db.sh $(PYTHON) -m unittest discover -s scripts -p 'test_*.py'

test: test-backend test-frontend test-studio test-scripts ## Run all unit and integration tests

e2e: ## Run full-stack Playwright tests
	scripts/with_test_db.sh bash scripts/run_e2e.sh

bench: ## Write benchmarks to BENCH_OUT
	bash benchmarks/run.sh --out-dir "$(BENCH_OUT)"

check-all: lint test e2e ## Run lint, unit, integration and end-to-end checks
