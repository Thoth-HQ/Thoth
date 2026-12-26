<p align="center">
  <img src="frontend/public/icons/thoth-mark.svg" width="64" alt="Thoth logo">
</p>

# Thoth

Self-hosted Dutch vocabulary trainer built as a mobile-first PWA. Learn words in context, drill articles, conjugations, spelling, cloze, and word order, and schedule long-term reviews with FSRS v4.

**[Try the live demo](https://demo.thothlang.app)** — Click **Try Demo** to explore the built-in 100-word **Dutch Essentials** deck with no sign-up. The shared sandbox resets on the hour and restricts persistent free-text writes and paid external APIs.

## Screenshots

<p align="center">
  <img src="docs/screenshots/home.png" width="240" alt="Home screen with daily Learn and Review counts">
  <img src="docs/screenshots/learn-detail.png" width="240" alt="Word detail view with conjugations, senses, and bilingual examples">
</p>

## Features

- **Learn & Review**: Three-stage in-session learning followed by FSRS v4 spaced repetition, with progress shared across decks.
- **Targeted Dutch Drills**: Article Sprint (`de`/`het`), Verb Conjugation (including separable verbs), Audio Spelling, Cloze, Word Order (V2 and split prefixes), and Audio Walk.
- **Dictionary & Corpus**: Tap any inflected word in a sentence to resolve its lemma and browse parallel corpus examples.
- **Photo Capture**: On-device Dutch OCR with 7-day browser-local history and optional cloud Vision refinement.
- **Ready Out of the Box**: Ships with the original 100-word **Dutch Essentials** starter deck, dictionary entries, and curated sentences—no API keys required.

## Quick start

Requires Docker Engine with Compose v2 on a host with ports 80 and 443 available.

```bash
git clone https://github.com/Thoth-HQ/Thoth.git
cd Thoth
cp .env.example .env
chmod 600 .env
```

Edit `.env` before starting:

- Set `DOMAIN` to your hostname (or `:80` for local HTTP testing).
- Generate independent random values for `POSTGRES_PASSWORD` and `JWT_SECRET` (`openssl rand -hex 32`).
- Set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD`, keep `ALLOW_REGISTRATION=false`, `DEMO_MODE=false`, and leave `DEMO_USER_EMAIL` empty.
- For a dedicated public sandbox, see [Standalone Demo](deploy/DEPLOY.md#standalone-demo).

```bash
mkdir -p data/pgdata data/audio/lookup data/backups data/packs
sudo chown 10001:10001 data/audio/lookup
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
docker compose --env-file .env -f deploy/docker-compose.yml ps
```

Startup applies migrations and seeds **Dutch Essentials** automatically when no public deck exists. See [deploy/DEPLOY.md](deploy/DEPLOY.md) for HTTPS, shared reverse proxies, backups, restore drills, and optional monitoring.

### Local development

- `make dev` — start local services without opening a browser (`make help` lists all targets)
- `make lint` — Go formatting, `golangci-lint`, `CGO_ENABLED=0` build, TypeScript, Knip, shell & Compose checks
- `make test` — Go (`-race` + `goleak`), Vitest, and Python tests (uses disposable PostgreSQL by default)
- `make e2e` — full-stack Playwright suite against PostgreSQL

## Architecture

```mermaid
flowchart LR
    Client["React PWA"] -->|HTTPS| Edge["Caddy 2"]
    Edge -->|API| App["Go modular monolith<br/>(chi + sqlc + pgx/v5 + go-fsrs/v4)"]
    App --> DB["PostgreSQL 16"]
    App -.-> Speech["Azure TTS (optional)"]
    App -.-> Vision["Vision API (optional)"]
    App -. metrics .-> Prom["Prometheus (optional)"]
    Prom -.-> Grafana["Grafana"]
    Grafana -.-> Alerts["Telegram alerts"]
```

- **Four-layer Go monolith**: `domain` → `application` → `infra` → `interfaces`, compiled as a static `CGO_ENABLED=0` binary.
- **Consistent study writes**: Mandatory `Idempotency-Key` replay protection with advisory locks, versioned Learn sessions, and optimistic Review schedule versions.
- **Hardened runtime**: Non-root `10001:10001`, read-only root filesystem, `cap_drop: [ALL]`, and automatic deploy rollback on failed health checks.

## Benchmarks & security

Single-node run through Caddy at commit `c457999` (PostgreSQL 512 MiB / 1.5 vCPU, backend 256 MiB / 1.5 vCPU, Caddy 128 MiB / 0.5 vCPU; full report in [benchmarks/RESULTS.md](benchmarks/RESULTS.md)):

| Workload | Throughput | Error rate | p50 | p95 |
| --- | ---: | ---: | ---: | ---: |
| 300 concurrent learners (2–4 s think time) | 88.0 RPS | 0.00% | 4.0 ms | 370.3 ms |
| Peak throughput (25 VUs, no think time) | 181.9 RPS | 0.00% | 84.0 ms | 399.9 ms |

- Peak backend memory: **40.3 / 256 MiB**
- Idempotency storm (20 VUs × 10 retries): **800 / 800** passed, 0 duplicate writes, 10 / 10 tampered replays rejected (`409`), p95 26.72 ms
- Adversarial security probes ([benchmarks/security_probe.py](benchmarks/security_probe.py)): **14 / 14 PASS**

## Tech stack

| Area | Stack |
| --- | --- |
| Frontend | React, TypeScript, Vite, Tailwind CSS, vite-plugin-pwa, Tesseract.js |
| Backend | Go, chi, sqlc, pgx/v5, go-fsrs/v4 |
| Data & ETL | PostgreSQL 16, JSONB, Python |
| Operations | Docker Compose, Caddy 2, GitHub Actions, Prometheus, Grafana |

## Documentation

- [OpenSpec specifications](openspec/specs/) — behavioral baseline across 13 capabilities
- [Architecture](docs/Architecture.md) — module boundaries, data ownership, transactions, and lock orders
- [ADRs](docs/decisions/README.md) — architectural decision records
- [Testing & traceability](docs/testing.md) — capability-to-suite mapping and verification entrypoints
- [Deployment & recovery](deploy/DEPLOY.md) — configuration, backups, restore drills, rollback, and monitoring

## License & content

- **Code**: Licensed under [AGPL-3.0](LICENSE).
- **Starter deck**: [Dutch Essentials](backend/internal/db/starter/dutch_essentials.json) is an original 100-word dataset with bilingual examples.
- **Bring your own data**: Optional [scripts](scripts/) import your own decks, Wiktionary dumps, and open parallel corpora. No third-party copyrighted wordlists or audio are distributed here.
