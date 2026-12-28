# Testing & Traceability Guide

> **Related**: [AGENTS.md](../AGENTS.md) · [Architecture](./Architecture.md) · [OpenSpec Baseline](../openspec/specs/) · [Makefile](../Makefile)

This document maps each OpenSpec capability to its primary automated test suites and tracks known coverage gaps. It intentionally stays at the **Capability → Test Suite** level rather than maintaining a per-case matrix.

---

## 1. Local & CI Verification Entrypoints

Run verification through the root [Makefile](../Makefile):

| Command | Scope |
|---|---|
| `make lint` | Go formatting, `golangci-lint v2.15`, `CGO_ENABLED=0` build, TypeScript `tsc --noEmit` (`frontend/` and `studio/`), Knip, shell syntax, Compose config, `git diff --check` |
| `make test` | `test-backend` (`go test -race` + `goleak` goroutine leak checks, zero skips allowed), `test-frontend` (Vitest), `test-studio` (Studio Vitest), `test-scripts` (Python unittest) |
| `make e2e` | Full-stack Playwright smoke tests against PostgreSQL 16 (`frontend/e2e/{smoke,studio}.spec.ts`) |
| `make check-all` | `lint` + `test` + `e2e` |
| `openspec validate --all --strict --no-interactive` | Strict OpenSpec 2.4.2 format validation across `openspec/specs/` and `openspec/changes/` |

### Local vs. CI Coverage Differences

- **CI only** ([.github/workflows/ci.yml](../.github/workflows/ci.yml)): `go vet`, `govulncheck`, Docker image builds, non-root `10001` checks, Caddy config validation, Trivy container scanning, Prometheus `promtool` & Grafana alert smoke tests, isolated `restore_drill.sh` smoke test, and pinned `@fission-ai/openspec@2.4.2` validation.
- **Local `make test-scripts` vs. CI**: `make test-scripts` runs `test_check_env.py`, `test_build_packs.py`, and `test_import_corpus.py`; CI `deploy-check` currently runs `test_check_env.py`.
- **On-demand benchmarks**: `make bench` runs `benchmarks/run.sh` (k6 load & idempotency storm, PostgreSQL `EXPLAIN` plans, isolated RTO drill, and 14 adversarial security probes in `benchmarks/security_probe.py`).

---

## 2. Capability → Test Suite Traceability

| Capability Spec | Backend Suites (`backend/internal/`) | Frontend / E2E / Script Suites | Static Coverage |
|---|---|---|---|
| [account-access](../openspec/specs/account-access/spec.md) | `domain/account/entity_test.go`, `application/account/service_test.go`, `infra/security/security_test.go`, `infra/persistence/account/{postgres,demo}_test.go`, `interfaces/http/account/handler_test.go`, `interfaces/http/middleware/{auth,ratelimit,demo}_test.go`, `interfaces/http/router/demo_test.go` | `frontend/src/api/client.test.ts`, `frontend/src/pages/pages.test.tsx`, `frontend/e2e/smoke.spec.ts`, `benchmarks/security_probe.py` | Strong |
| [deck-management](../openspec/specs/deck-management/spec.md) | `domain/study/decks_test.go`, `infra/persistence/study/postgres_test.go`, `interfaces/http/router/router_test.go` | `frontend/src/pages/pages.test.tsx` | Strong |
| [vocabulary-content](../openspec/specs/vocabulary-content/spec.md) | `db/starter/starter_test.go`, `infra/persistence/admin/starter_test.go`, `interfaces/http/router/starter_test.go` | `scripts/test_build_packs.py` | Moderate (ETL scripts lack unit tests) |
| [word-learning](../openspec/specs/word-learning/spec.md) | `domain/study/rules_test.go`, `application/study/service_test.go`, `infra/persistence/study/postgres_test.go`, `interfaces/http/router/router_test.go` | `frontend/src/session/{learnMachine,learnCheckpoint,localStudy}.test.ts`, `frontend/src/pages/study.test.tsx`, `frontend/e2e/smoke.spec.ts` | Strong |
| [spaced-review](../openspec/specs/spaced-review/spec.md) | `domain/srs/engine_test.go`, `domain/study/rules_test.go`, `infra/persistence/study/postgres_test.go`, `interfaces/http/router/router_test.go` | `frontend/src/pages/study.test.tsx`, `frontend/e2e/smoke.spec.ts`, `benchmarks/k6/idempotency_storm.js` | Strong |
| [study-progress](../openspec/specs/study-progress/spec.md) | `domain/study/rules_test.go`, `infra/persistence/study/{postgres,boosters}_test.go`, `interfaces/http/router/{router,boosters}_test.go` | `frontend/src/pages/pages.test.tsx`, `frontend/e2e/smoke.spec.ts` | Strong |
| [dictionary](../openspec/specs/dictionary/spec.md) | `domain/dictionary/entity_test.go`, `application/dictionary/service_test.go`, `infra/tts/tts_test.go`, `infra/persistence/dictionary/postgres_test.go`, `interfaces/http/dictionary/handler_test.go` | `frontend/src/session/tokenize.test.ts`, `frontend/src/components/lookupExport.test.tsx`, `frontend/e2e/smoke.spec.ts` | Strong |
| [corpus](../openspec/specs/corpus/spec.md) | `domain/corpus/entity_test.go`, `application/corpus/service_test.go`, `infra/persistence/corpus/postgres_test.go`, `interfaces/http/router/corpus_test.go` | `frontend/src/components/corpus.test.tsx`, `scripts/test_import_corpus.py`, `frontend/e2e/smoke.spec.ts` | Strong |
| [targeted-practice](../openspec/specs/targeted-practice/spec.md) | `domain/study/{boosters,cloze}_test.go`, `application/study/cloze_test.go`, `infra/persistence/study/{boosters,cloze}_test.go`, `interfaces/http/router/{boosters,cloze}_test.go` | `frontend/src/components/{DrillSession,DrillCloze,DrillTokenOrder}.test.tsx`, `frontend/src/pages/{articleSprint,spelling,verbPractice,cloze,grammar,audioWalk}.test.tsx`, `frontend/src/session/{articleRules,spelling,verbDrill,cloze,grammar,audioWalk,practice,timer}.test.ts`, `frontend/e2e/smoke.spec.ts` | Strong |
| [personal-library](../openspec/specs/personal-library/spec.md) | `domain/study/{boosters,export}_test.go`, `application/study/export_test.go`, `infra/persistence/study/{boosters,export}_test.go`, `interfaces/http/router/boosters_test.go` | `frontend/src/session/{extrasStore,exportData}.test.ts`, `frontend/src/components/lookupExport.test.tsx` | Strong |
| [photo-capture](../openspec/specs/photo-capture/spec.md) | `domain/capture/capture_test.go`, `application/capture/service_test.go`, `infra/capture/{images,vision}_test.go`, `infra/persistence/capture/postgres_test.go`, `interfaces/http/router/router_test.go` (`TestCaptureEndpoints`, `TestCaptureDisabledVision`) | `frontend/src/session/{captureMedia,captureStore}.test.ts`, `frontend/src/components/capture.test.tsx`, `frontend/e2e/smoke.spec.ts`, `benchmarks/security_probe.py` | Strong |
| [content-sync](../openspec/specs/content-sync/spec.md) | `infra/persistence/study/postgres_test.go`, `interfaces/http/router/router_test.go` | `frontend/src/session/{packStore,localStudy,cache}.test.ts`, `frontend/dev/pwa.test.ts`, `scripts/test_build_packs.py` | Moderate (no offline browser E2E) |
| [study-experience](../openspec/specs/study-experience/spec.md) | `infra/persistence/study/boosters_test.go`, `interfaces/http/router/boosters_test.go` | `frontend/src/features/registry.test.ts`, `frontend/src/audio/player.test.ts`, `frontend/src/session/{preferences,preferencesSync}.test.ts`, `frontend/src/components/ErrorBoundary.test.tsx`, `frontend/dev/{pwa,audio}.test.ts`, `frontend/e2e/smoke.spec.ts` | Moderate (no Safari standalone CI) |
| `studio-workspace` (`add-thoth-studio-media`) | `interfaces/http/router/studio_test.go`, `infra/config/config_test.go` | `studio/src/App.test.tsx`, `studio/src/api/api.test.ts`, `frontend/dev/pwa.test.ts`, `frontend/e2e/studio.spec.ts` | Strong |
| `studio-media-reader` (`add-thoth-studio-media`) | `application/studio/service_test.go`, `infra/studio/client_test.go`, `infra/persistence/studio/{repository,sync}_test.go`, `interfaces/http/router/{studio,demo}_test.go`, `infra/persistence/account/demo_test.go` | `studio/src/utils/{segmenter,subtitles}.test.ts`, `studio/src/App.test.tsx`, `frontend/e2e/studio.spec.ts` | Strong |
| `word-promotion` (`add-thoth-studio-media`) | `infra/persistence/studio/repository_test.go`, `interfaces/http/router/{studio,demo}_test.go` | `studio/src/App.test.tsx`, `frontend/e2e/studio.spec.ts` | Strong |

> **Infrastructure & Ops Suites**: `cmd/server/main_test.go`, `application/admin/service_test.go`, `infra/{config,database,logging,metrics}/*_test.go`, `infra/persistence/admin/postgres_test.go`, `interfaces/cli/admin_test.go`, `interfaces/http/router/{logging,metrics}_test.go`, `interfaces/http/middleware/logging_test.go`, 34 package-level `leak_test.go` files (`goleak`), `deploy/monitoring/prometheus/alerts_test.yml`, `deploy/restore_drill.sh`, and `scripts/test_check_env.py`.

---

### Study write regression coverage

- `make test-backend` checks migration 011 over existing data, single printable ASCII `Idempotency-Key` headers, per-user replays, payload conflicts, expiry at the 168-hour boundary, and cleanup shutdown under the race detector and goleak. The expiry test uses an isolated PostgreSQL schema and verifies durable counts and duration.
- Persistence tests exercise `learn_session_version` across deck switches and Demo resets, membership checks, concurrent `schedule_version` conflicts, favorite toggles and acceptance across midnight. Domain tests cover the 23- and 25-hour days in `Europe/Amsterdam`.
- `make test-frontend` covers versioned checkpoints, compact queue hydration, updated `Again` versions, conflict refresh and sparse choice pools. `make e2e` verifies keyed requests and rejection of a stale Learn session after a round trip between decks.

### Standalone Demo regression coverage

- PostgreSQL tests verify migration `013`, account isolation, password reset protection, atomic reseeding and both session versions. Router tests exercise stale tokens beyond the failed-auth limit, cached-only speech and blocked writes. Server tests use `testing/synctest` for hourly boundaries, transient failure and shutdown.
- `make e2e` starts the standard backend and preview on ports 18080 and 4173 and the standalone Demo on 18081 and 4174. The test database role must be able to create a disposable database. The harness drops it on exit. Use a PostgreSQL URL and either `psql` or Python with `psycopg`.
- Playwright verifies passwordless entry, seeded progress, hidden controls and API restrictions. It runs `thoth-server admin demo reset --json` in a separate process and checks that a stale request triggers one new login and returns to Home. Vitest covers failed re-entry and concurrent unauthorized responses.

## 3. Known Coverage Gaps

1. **Offline & PWA Browser E2E**: `packStore` and `localStudy` are unit-tested in jsdom, but Playwright does not yet test offline network transitions, Service Worker isolation, or cross-account logout cache cleanup.
2. **iOS Safari Standalone Verification**: Playwright runs Chromium; real iOS Safari standalone viewport (`100dvh`), audio unlock, native Dutch `SpeechSynthesis` voice quality, and storage eviction require manual device testing.
3. **Offline Python ETL**: `scripts/import_anki.py`, `build_dict.py`, `generate_tts.py`, and `sync_public.sh` have no automated unit/fixture tests, and CI does not yet run `test_build_packs.py` or `test_import_corpus.py`.


## Bilingual coverage

- `make test` checks migration `014` defaults, constraints and repeatability, per-user language updates, saved Chinese sentences, all 100 starter translations and additive reseeding. Python tests use simulated model responses to verify the default 20-word cap and translation merging.
- Vitest covers language switching, account hydration and blank or missing Chinese fallback. `make e2e` verifies persisted language, navigation and Dutch Essentials translations against the isolated Demo database.
