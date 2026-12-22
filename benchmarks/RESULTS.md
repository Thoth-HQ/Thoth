# Thoth Benchmark & Security Report (Stage 4B)

Reproducible command:

```bash
./benchmarks/run.sh --out-dir /tmp/thoth-bench-out
```

Baseline commit: `c457999` (`master`, post-PR #25 and PR #26), with A12b/A12c rate limiting and the concurrent FSRS `now < card.LastReview` clamp fix applied.

## 1. Environment & Resource Caps

- Host: `Linux 6.18.68-1-cachyos-lts x86_64`, `12` logical CPUs, `31Gi` RAM, Docker `29.10.2`.
- Container caps (mirroring single-node production constraints):
  - `thoth-db` (`postgres:16-alpine`): `512 MiB` RAM, `1.5` vCPU.
  - `thoth-backend` (`thoth-backend:bench`, UID `10001:10001`, `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, `pgxpool MaxConns=15`): `256 MiB` RAM, `1.5` vCPU.
  - `thoth-caddy` (`thoth-web:bench`, `no-new-privileges:true`, `DOMAIN=:80`): `128 MiB` RAM, `0.5` vCPU.
- Dataset (`seed_bench.sql` + `ci_seed.sql` + migrations `001`–`009`):
  - `users`: `200` (`bench001..bench200@example.invalid`)
  - `words`: `520` (`509` rows in `deck_words`)
  - `dict_entries`: `138,944`
  - `corpus_sentences`: `100,020` (`spoken` / `neutral` / `formal`)
  - `learning_targets`: `200`
  - `practice_attempts`: `100,000`
  - `user_mistakes`: `10,000` (`600` active in `open`/`clearing`, `9,400` `resolved`/`dismissed`)
  - `user_progress`: `20,000` authentic `go-fsrs/v4` due cards (`200 users × 100 words`, graduated via `POST /api/learn/graduate`)
  - Seed duration: `13s` under `512 MiB` PostgreSQL cap.

## 2. Rate-Limiting Controls Implemented

- Failed/missing authentication (A12b): `AuthWithRateLimit` in `backend/internal/interfaces/http/middleware/auth.go` validates Bearer JWTs first and increments `auth_fail:<ip>` (`120/min`) only on failed or missing auth. Valid tokens from the same IP are never blocked. Rejections return `429` with `Retry-After` and increment `thoth_auth_rate_limited_total{scope="auth_fail_ip"}`.
- Expensive authenticated endpoints (A12c): `LimitByUser` in `backend/internal/interfaces/http/middleware/ratelimit.go` enforces isolated per-user limits wired in `backend/internal/interfaces/http/router/router.go`:
  - `user_search`: `60/min` on `/api/corpus/search`, `/api/words/{id}/examples`, and `/api/dictionary/search`.
  - `user_export`: `10/min` on `/api/export`.
  - `user_tts`: `30/min` on `/api/tts/lookup`.
  - Rejections return `429` with `Retry-After` and increment `thoth_api_rate_limited_total{scope=...}`.

## 3. PostgreSQL 16 `EXPLAIN (ANALYZE, BUFFERS)` & Index Sizes

| Object | Size |
| --- | --- |
| `corpus_sentences` | `25 MB` |
| `idx_corpus_nl_trgm` (GIN) | `16 MB` |
| `idx_corpus_nl_tsv` (GIN) | `10088 kB` |
| `practice_attempts` | `17 MB` |
| `practice_attempts_pkey` | `7280 kB` |
| `idx_practice_attempts_user_target` | `7040 kB` |
| `user_mistakes` | `1312 kB` |
| `user_mistakes_pkey` | `416 kB` |
| `idx_user_mistakes_active` (partial `WHERE state IN ('open','clearing')`) | **`48 kB`** |

| Query | Plan Node | Execution Time | Buffers |
| --- | --- | ---: | --- |
| `CountActiveMistakes` (`study.sql:534`) | `Index Only Scan using idx_user_mistakes_active` | `0.056 ms` | `shared hit=7` |
| `ListActiveMistakes LIMIT 10` (`study.sql:537-542`) | `Index Scan using idx_user_mistakes_active` + `Merge Join` | `0.133 ms` | `shared hit=24` |
| `SearchCorpusFTS` (`opbellen \| opgebeld \| bel`, `spoken`) | `Bitmap Index Scan on idx_corpus_nl_tsv` (20,003 → 6,668 after `register` filter) | `15.961 ms` | `shared hit=1893 read=5` |
| `SearchCorpusTrigram` (`%op de trein%`) | `Bitmap Index Scan on idx_corpus_nl_trgm` (10,001 rows + regex boost sort) | `29.671 ms` | `shared hit=1448 read=44` |
| `DISTINCT ON` over `practice_attempts` (baseline comparison) | `Index Scan using idx_practice_attempts_user_target` (500 rows for 1 user) | `0.199 ms` | `shared hit=510 read=1` |

## 4. Restore Drill RTO (100k-Row Dataset)

Executed with `deploy/restore_drill.sh --allow-missing-captures --min-users 200 --min-words 500 --json` in an isolated `--network none` `postgres:16-alpine` container:

- Status: `PASS`
- Dump size: `6,373,308` bytes (`6.08 MiB`, custom format `-Fc`)
- Restore time: `6,000 ms`
- Verification time: `1,996 ms`
- **Measured RTO: `8.00 s`** (`7,996 ms`)
- Migrations applied: `9` (`009_practice_targets_and_mistakes.sql`)
- Constraints: `invalid_constraints = 0`, `fk_constraints_validated = 33`

## 5. Concurrency & Idempotency Storm (`k6`)

`20` VUs × `10` iterations hammering `10` shared `Idempotency-Key`s on both `POST /api/review/submit` and `POST /api/practice/attempts`, followed by `10` tampered payload replays in `teardown()`:

- Checks succeeded: **`800 / 800` (`100.00%`)**
- Total requests: `410` (`2,930.8 req/s` burst)
- Latency: `avg=4.36 ms`, `p50=2.06 ms`, `p95=26.72 ms`, `p99=37.35 ms`, `max=41.12 ms`
- `http_req_failed`: `10 / 410` (`2.43%` — all `10` are the expected `409 Conflict` responses from the tampered payload replay check)
- Database post-storm audit:
  - `review_logs` (for `bench001..bench010`, `mode='review'`): **`10`** (0 double-writes)
  - `practice_attempts` (`operation_key LIKE 'storm-%-att-%'`): **`10`** (0 double-writes)
  - `daily_checkins` (`sum(reviewed_count)` for `bench001..bench010`): **`10`** (0 double-counted checkins)
  - `tamper_409_ok`: **`10 / 10`**

## 6. Concurrent Learner Capacity (`k6` via Caddy)

Mixed workload: `20%` `/api/home`, `15%` `/api/review/queue`, `20%` `POST /api/review/submit` (`rating="again"`), `15%` `POST /api/practice/attempts`, `10%` `/api/practice/mistakes`, `10%` `/api/corpus/search` (FTS + trigram phrase mix), `10%` `/api/lookup`.

### 6.1 Paced Learners (`2.0–4.0s` think time, `20s` per tier)

| VUs | Reqs | RPS | Fail Rate | p50 | p95 | p99 | Max | DB CPU / Mem | Backend CPU / Mem | Caddy CPU / Mem | Pool Empty Waits (cum.) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| `50` | `356` | `15.3` | `0.00%` | `6.7 ms` | `47.5 ms` | `71.2 ms` | `165.6 ms` | `6.62%` / `238.6 MiB` | `3.14%` / `15.39 MiB` | `1.63%` / `39.37 MiB` | `108` (`0.36 s`) |
| `100` | `718` | `30.2` | `0.00%` | `6.0 ms` | `53.4 ms` | `70.5 ms` | `134.0 ms` | `13.03%` / `250.8 MiB` | `4.23%` / `18.29 MiB` | `2.93%` / `43.52 MiB` | `329` (`1.03 s`) |
| `200` | `1,423` | `59.8` | `0.00%` | `4.5 ms` | `152.6 ms` | `424.6 ms` | `655.8 ms` | `28.90%` / `262.3 MiB` | `2.73%` / `22.43 MiB` | `1.59%` / `61.83 MiB` | `802` (`24.41 s`) |
| `300` | `2,100` | `88.0` | `0.00%` | `4.0 ms` | `370.3 ms` | `740.1 ms` | `913.2 ms` | `62.18%` / `265.4 MiB` | `11.51%` / `30.29 MiB` | `5.84%` / `74.22 MiB` | `1,537` (`91.85 s`) |

### 6.2 Zero-Think-Time Saturation (`sleep=0`, `15s` per tier)

| VUs | Reqs | RPS | Fail Rate | p50 | p95 | p99 | Max | DB CPU / Mem | Backend CPU / Mem | Pool Acquired / Max | Pool Empty Waits (cum.) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| `10` | `1,828` | `120.6` | `0.00%` | `8.3 ms` | `381.5 ms` | `1,082.7 ms` | `1,901.6 ms` | `151.09%` / `268.2 MiB` | `10.49%` / `31.71 MiB` | `10 / 15` | `1,537` (`91.85 s`) |
| `25` | `2,755` | **`181.9`** | `0.00%` | `84.0 ms` | `399.9 ms` | `1,400.1 ms` | `2,586.9 ms` | `152.04%` / `269.6 MiB` | `9.46%` / `31.68 MiB` | `15 / 15` | `4,889` (`158.73 s`) |
| `50` | `1,445` | `88.7` | `0.00%` | `390.0 ms` | `1,581.0 ms` | `2,277.9 ms` | `3,709.6 ms` | `151.46%` / `270.3 MiB` | `11.38%` / `32.69 MiB` | `15 / 15` | `8,662` (`483.50 s`) |
| `100` | `1,958` | `125.9` | `0.00%` | `572.9 ms` | `2,277.2 ms` | `2,903.5 ms` | `4,598.5 ms` | `151.07%` / `269.5 MiB` | `15.91%` / `36.59 MiB` | `15 / 15` | `12,229` (`1,381.15 s`) |
| `150` | `2,250` | `146.3` | `0.00%` | `687.1 ms` | `2,901.9 ms` | `4,339.2 ms` | `5,098.1 ms` | `154.41%` / `270.5 MiB` | `14.13%` / `40.29 MiB` | `15 / 15` | `18,055` (`3,050.96 s`) |

### Bottleneck Analysis

- Memory headroom stayed wide across all tiers: peak DB `270.5 / 512 MiB` (`52.8%`), backend `40.3 / 256 MiB` (`15.7%`), Caddy `74.2 / 128 MiB` (`58.0%`).
- Zero errors (`0.00%` fail rate, `0` `status_class="5xx"` entries) and zero false-positive `429`s (`thoth_api_rate_limited_total = 0` across all 3 scopes prior to Phase 5) occurred across all 9 load tiers (`14,833` total HTTP requests).
- Primary bottleneck is **PostgreSQL CPU (`1.5` vCPU cap saturated at `151%–154%`) combined with `pgxpool` `MaxConns=15` queuing** on `SearchCorpusFTS` (`16.0 ms`) and `SearchCorpusTrigram` (`29.7 ms`) regex-sort queries. At `25` concurrent zero-think-time clients, throughput peaks at **`181.9 RPS`**; under sustained higher concurrency, connection queuing pushes `p95` up to `2.90 s`.
- Note on `docker stats` vs production: realistic VPS SSD I/O latency and TLS handshakes will add modest overhead, while `paced` users typically pause longer than `2–4s` when reading definitions and examples.

## 7. Adversarial Security & Abuse Probe Results (`benchmarks/security_probe.py`)

Summary: **`14 / 14 PASS`**, `hard_failures = 0`.

| ID | Attack Vector | Status | Measured Evidence |
| --- | --- | --- | --- |
| A1 | Per-email login brute force | `PASS` | `10×401`, `2×429`, `Retry-After: 60`, `login_email_delta=2.0` |
| A2 | IP brute force + spoofed `X-Real-IP`/`X-Forwarded-For` | `PASS` | `6×401` (slots 15–20), `4×429`, `Retry-After: 60`, `login_ip_delta=4.0` |
| A3 | Login user enumeration | `PASS` | Identical `401 {"error":"Unauthorized"}` for nonexistent and existing emails |
| A4 | Registration abuse (`ALLOW_REGISTRATION=false`) | `PASS` | `10×403`, `2×429`, `register_ip_delta=2.0` |
| A5 | JWT forgery & header injection (8 vectors) | `PASS` | All `8` (`missing_header`, `alg_none`, `wrong_secret`, `expired`, `zero_uid`, `negative_uid`, `dup_headers`, `whitespace_token`) returned `401` |
| A6 | Cross-tenant IDOR | `PASS` | Attacker got `404` on victim private deck (`PATCH`/`DELETE`/`pack`) and capture (`GET`/`image`/`DELETE`); `word_note_leaked=false`; victim resources remained `200` |
| A7 | SQLi, LIKE wildcard & ReDoS regex injection (18 probes) | `PASS` | `0` `5xx`; statuses `[200, 404]` |
| A8 | Path traversal (backend & Caddy) | `PASS` | `leak=False`; `/api/lookup` `404`, `/api/tts/lookup` `400`; Caddy `/audio/*`, `/packs/*`, URL-encoded `%2e%2e/%2e%2e`, and `/api/captures/..` normalize and fall back to SPA `text/html` (`200`) |
| A9 | Oversized JSON, unknown field, 5.5 MiB upload, 5000×5000 PNG bomb | `PASS` | `json_1.5m=400`, `unknown_field=400`, `upload_5.5m=413`, `png_5000x5000=400` |
| A10 | Idempotency payload tampering | `PASS` | Original `200`, tampered `409 Conflict` |
| A11 | Slowloris slow-header DoS (20 sockets, 13s hold) | `PASS` | `20/20` closed by `ReadHeaderTimeout=10s`; concurrent `/api/health` `20/20` OK (`max=2.81 ms`) |
| A12a | Caddy security response headers | `PASS` | `nosniff`, `DENY`, `strict-origin-when-cross-origin`, `no-store` |
| A12b | Invalid-JWT flood (40 threads × 5s) | `PASS` | `7,409` reqs (`1,475 RPS`), `112×401`, `7,297×429`, `0×5xx`, `auth_fail_ip_delta=7297.0`, `health_after=200`, `valid_same_ip=200` |
| A12c | Per-user expensive flood (export/search/tts) | `PASS` | `export=10×200 / 5×429 (delta=5.0)`, `search=60×200 / 10×429 (delta=10.0)`, `tts=30×200 / 5×429 (delta=5.0)`, `victim=(200,200,200)` |

## 8. Resolved Defects & Remaining Optional Follow-up

- **Resolved — A12b/A12c rate-limiting gaps**: Both unauthenticated invalid-JWT floods (`auth_fail_ip=120/min`) and per-user expensive endpoint floods (`user_search=60/min`, `user_export=10/min`, `user_tts=30/min`) are now enforced and verified (`14 / 14 PASS`, zero impact on valid same-IP tokens or other users, zero false-positive `429`s across load tiers).
- **Resolved — concurrent FSRS `now < card.LastReview` `HTTP 500` race**: Under concurrent same-user `POST /api/review/submit` load (caught in the preceding `paced_300` and `saturation_10..50` run), an earlier `time.Now()` could acquire the DB lock after a later review persisted `card.LastReview`, causing `go-fsrs/v4` to return `ErrCodeInvalidInput` (`HTTP 500`). Fixed by clamping `now` to `card.LastReview` in `Engine.Review` and `Engine.PreviewIntervals` (`backend/internal/domain/srs/engine.go`), covered by `TestReviewAndPreviewBeforeLastReview`, and verified at `0.00%` fail rate across all 9 load tiers.
- **Optional follow-up**: Consider a partial/composite index or pre-filtered register index for `corpus_sentences` if corpus size grows beyond `100k` rows (currently `13,335` of `20,003` FTS rows are filtered out by `register = 'spoken'`).
