<p align="center">
  <img src="frontend/public/icons/thoth-mark.svg" width="64" alt="Thoth logo">
</p>

# Thoth

Thoth is a self-hosted Dutch vocabulary trainer. Learn when *eten* means “to eat” and when it means “food,” practice the past tense, and come back when the next review is due. Install the PWA on your phone or use it in a desktop browser.

**[Try the live demo](https://demo.thothlang.app)** — Select **Try Demo** to explore Dutch Essentials without signing up. Everyone shares the same learner. Progress resets at the start of each hour. Your next request returns you to Home. You can study, switch public decks, and use local captures. Notes and saved sentences are read-only. Private decks, cloud image analysis, and uncached speech synthesis are unavailable.

## Screenshots

<p align="center">
  <img src="docs/screenshots/home.png" width="240" alt="Home with today's Learn and Review counts">
  <img src="docs/screenshots/learn-detail.png" width="240" alt="The verb eten and the noun het eten with conjugations and bilingual examples">
</p>

## Key features

- **Learn and review.** Each new word gets three rounds of practice. Choose its meaning, then recall it twice in context. FSRS v4 schedules reviews across days. Progress follows the word across decks.
- **Dutch drills.** Choose `de` or `het` in Article Sprint, practice verb conjugation with separable verbs, and type what you hear in Audio Spelling. Turn saved sentences into Cloze exercises. Word Order drills cover verb-second (V2) placement and split verb prefixes.
- **Dictionary and corpus.** Tap an inflected word in a sentence to look up its base form. Search the corpus for more examples in context.
- **Photo Capture.** Extract Dutch text from a menu or sign with on-device OCR. An optional server-side Vision API can refine the result.
- **Built-in deck.** A fresh instance starts with 100 words, bilingual examples, dictionary entries, and searchable sentences. No import or API key is required.

## Quick start

Use Docker Engine with Compose v2 on a host with ports 80 and 443 available.

```bash
git clone https://github.com/pluto-han/Thoth.git
cd Thoth
cp .env.example .env
chmod 600 .env
```

Edit `.env` before starting the containers.

- Set `DOMAIN` to a hostname pointing at the server, or use `:80` for local HTTP testing.
- Replace `POSTGRES_PASSWORD` and `JWT_SECRET` with independent random values. Run `openssl rand -hex 32` once for each.
- For a personal instance, set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD`. Keep `DEMO_MODE=false`, leave `DEMO_USER_EMAIL` empty and use `ALLOW_REGISTRATION=false` for closed registration.
- For a [standalone Demo](deploy/DEPLOY.md#standalone-demo), use a separate empty database, set `DEMO_MODE=true` and `ALLOW_REGISTRATION=false`, and clear both seed admin fields. Operators can run `thoth-server admin demo reset` for an immediate reset.

```bash
mkdir -p data/pgdata data/audio/lookup data/backups data/captures data/packs
chmod 0700 data/captures
sudo chown 10001:10001 data/captures data/audio/lookup
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
docker compose --env-file .env -f deploy/docker-compose.yml ps
```

The backend applies schema migrations at startup and seeds **Dutch Essentials** when no public deck exists. Once the database and backend are healthy, open your domain over HTTPS or visit `http://localhost` for local HTTP. Audio files are separate. See the [deployment guide](deploy/DEPLOY.md) for volume permissions, HTTPS, and proxy settings.

### Local development

- `make help` lists targets. `make dev` starts the local services without opening a browser.
- `make check-env` compares key names against `.env.example`. `make lint` includes golangci-lint v2.15 and Knip.
- `make test` runs Go, frontend and Python tests. `make e2e` runs Playwright.
- Tests use disposable PostgreSQL by default. Set `DATABASE_URL` only for a dedicated test database, as tests write to it directly.
- `make bench` writes results to `/tmp/thoth-bench-out` by default.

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

### Design highlights

- **Four layers, one Go binary.** Domain rules, application use cases, infrastructure, and HTTP interfaces stay separate. The scheduler can run in tests without a database.
- **Safe retries.** A transaction takes a user-scoped `pg_advisory_xact_lock` for the `Idempotency-Key`. A matching `request_hash` returns the saved result. A changed payload gets `409 Conflict`.
- **Targeted indexes.** PostgreSQL partial indexes cover due reviews and favorites. GIN indexes support full-text and trigram searches over Dutch sentences.
- **Deployment safeguards.** The backend runs as `10001:10001` with a read-only root filesystem and all Linux capabilities dropped. The deployment workflow rolls back to previous images if startup or health checks fail and a prior release is available.

## Benchmarks & security

The [benchmark report](benchmarks/RESULTS.md) records a single-node run through Caddy at commit `c457999`. The test capped PostgreSQL at 512 MiB / 1.5 vCPU, the backend at 256 MiB / 1.5 vCPU, and Caddy at 128 MiB / 0.5 vCPU.

| Workload | Throughput | Error rate | p50 | p95 |
| --- | ---: | ---: | ---: | ---: |
| 300 concurrent learners, 2–4 s think time | 88.0 RPS | 0.00% | 4.0 ms | 370.3 ms |
| Peak throughput, 25 virtual users, no think time | 181.9 RPS | 0.00% | 84.0 ms | 399.9 ms |

Backend memory peaked at **40.3 / 256 MiB** across all load levels. Above the throughput peak, PostgreSQL reached its CPU limit and requests queued for connections.

| Check | Measured result |
| --- | --- |
| Idempotency storm, 20 virtual users × 10 retry iterations | 800 / 800 checks passed, 0 duplicate writes, 10 / 10 tampered replays rejected with `409 Conflict`, p95 26.72 ms |
| [Isolated restore drill](deploy/restore_drill.sh), historical schema | **8.00 s RTO** including verification, 0 invalid constraints, 33 validated foreign keys |
| [Adversarial security probes](benchmarks/security_probe.py) | **14 / 14 PASS**, 0 hard failures |

Run the current benchmark suite from the repository root with `./benchmarks/run.sh --out-dir /tmp/thoth-bench-out`.

## Tech stack

| Area | Technologies |
| --- | --- |
| Mobile and web | React, TypeScript, Vite, Tailwind CSS, vite-plugin-pwa, Tesseract.js |
| API and scheduling | Go, chi, sqlc, pgx/v5, go-fsrs/v4 |
| Storage and data imports | PostgreSQL 16, JSONB, Python |
| Deployment and monitoring | Docker Compose, Caddy 2, GitHub Actions, Prometheus, Grafana, Telegram |

## Operations & documentation

- [Behavioral specifications](openspec/specs/) define the OpenSpec baseline across 13 product capabilities.
- [Architecture](docs/Architecture.md) describes module boundaries, data ownership, transactions, and lock orders.
- [Architecture decision records](docs/decisions/README.md) document long-term technical trade-offs and boundaries.
- [Testing & traceability](docs/testing.md) maps capabilities to test suites and tracks known coverage gaps.
- [Deployment and recovery](deploy/DEPLOY.md) covers configuration, backups, restore drills, rollback, and monitoring.
- [Benchmark results](benchmarks/RESULTS.md) include the dataset, query plans, load tests, and security checks.

## Content & licensing

**Code.** Thoth is licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)**. If you host a modified version, you must prominently offer its corresponding source to users who interact with it over the network, free of charge under AGPLv3.

**Built-in starter deck.** [Dutch Essentials](backend/internal/db/starter/dutch_essentials.json) is an original, openly distributed dataset of 100 Dutch words with bilingual examples.

**Bring your own data.** The optional [Python scripts](scripts/) support local imports of decks you own, Wiktionary dumps from Kaikki, and open parallel corpora. This repository distributes no third-party copyrighted wordlists or audio files.
