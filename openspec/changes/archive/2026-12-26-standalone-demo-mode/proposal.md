# Proposal

## Why

The current Demo sandbox shares an instance and database with regular accounts, silently adopts pre-existing users on email collision, lets visitors persist arbitrary free text or trigger resets that wipe other visitors' sessions, and relies on an idle-timeout reset instead of a predictable schedule. Isolating the official Demo into a dedicated standalone instance (`DEMO_MODE=true`) closes the final Phase 5 hardening item before public launch.

## What Changes

- **BREAKING** Add append-only migration `013_standalone_demo_mode.sql` extending `users` with `is_demo BOOLEAN NOT NULL DEFAULT FALSE`, `demo_session_version INTEGER NOT NULL DEFAULT 1`, `users_demo_session_version_check`, `users_demo_role_check`, and partial unique index `idx_users_single_demo`.
- **BREAKING** Replace `DEMO_RESET_IDLE_MINUTES` and implicit `DEMO_USER_EMAIL` activation with explicit `DEMO_MODE` (default `false`). When `DEMO_MODE=true`, reject `ALLOW_REGISTRATION=true` and `SEED_ADMIN_*`, default `DEMO_USER_EMAIL` to `demo@demo.thothlang.app`, and refuse startup if any non-demo user row exists in `users`. When `DEMO_MODE=false`, reject non-empty `DEMO_USER_EMAIL`.
- Keep passwordless `Try Demo` (`POST /api/auth/demo`) as the sole authentication path in `DEMO_MODE=true`: hide email/password fields on the login page and reject `POST /api/auth/login` with HTTP `403`. On standard instances (`DEMO_MODE=false`), omit `Try Demo` and return `demo_enabled: false`.
- **BREAKING** Block persistent user-authored free text and private-deck mutations in Demo sessions with HTTP `403` (`PUT /api/words/{id}/note`, `POST /api/decks`, `DELETE /api/decks/{id}`, `POST /api/decks/{id}/words`, `DELETE /api/decks/{id}/words/{word_id}`, `POST /api/sentences`, `DELETE /api/sentences/{id}`), alongside existing `POST /api/captures/enhance` blocking and cached-only `GET /api/tts/lookup`. Hide corresponding write triggers in the Demo UI while keeping Learn, Review, ephemeral drills, Dictionary, Corpus, local Captures, Favorites, Preferences, and public Deck switching playable.
- **BREAKING** Remove `POST /api/demo/reset`, idle-timeout login resets, the `demo_reset` rate-limit/metric scope, the frontend `resetDemo` API client helper, and the `Me` page `Reset demo` button.
- Add an hourly on-the-hour (`:00:00`) reset worker in `DEMO_MODE=true` and an emergency `thoth-server admin demo reset [--json]` CLI subcommand (refused on non-demo instances). Both execute the same atomic `ResetDemo` transaction, which increments `users.learn_session_version` and `users.demo_session_version`.
- Embed `is_demo` and `sv` (`demo_session_version`) in Demo JWTs, validate `sv` against PostgreSQL on every Demo request (returning `401 {"error":"demo_session_reset"}` on stale tokens without consuming `auth_fail_ip` rate-limit slots), and make the frontend clear local Demo state, auto re-enter via `POST /api/auth/demo` once, remount shell state, and navigate to `/`.
- Update `.env.example`, `deploy/docker-compose.yml`, `deploy/DEPLOY.md`, `docs/Architecture.md`, [ADR 0006](../../../docs/decisions/0006-open-source-licensing-starter-deck-and-demo-isolation.md), `docs/testing.md`, `README.md`, and dual-mode E2E tests (`scripts/run_e2e.sh`, `frontend/e2e/smoke.spec.ts`).

### Non-Goals

- Running Demo and real user accounts inside the same database or instance.
- Building a web admin panel for Demo management.
- Disabling ephemeral text input in Spelling, Verbs, Cloze, or Dictionary lookup.
- Changing FSRS scheduling rules, Learn graduation mechanics, or local Capture storage limits.

## Capabilities

### New Capabilities

None. Demo lifecycle, isolation, and restriction rules belong inside existing capabilities (no standalone `demo` capability spec).

### Modified Capabilities

- `account-access`: Standalone `DEMO_MODE` gating, passwordless-only Demo entry, `is_demo` identity isolation, removal of `POST /api/demo/reset` and idle reset, hourly on-the-hour reset with PostgreSQL-backed session invalidation, client auto re-entry, and `thoth-server admin demo reset` CLI.
- `personal-library`: Reject Demo writes to word notes (`PUT /api/words/{id}/note`) and favorite sentences (`POST /api/sentences`, `DELETE /api/sentences/{id}`) with HTTP `403` while preserving read access to seeded Demo items.
- `deck-management`: Reject Demo mutations to custom private decks (`POST /api/decks`, `DELETE /api/decks/{id}`, `POST /api/decks/{id}/words`, `DELETE /api/decks/{id}/words/{word_id}`) with HTTP `403` while preserving public deck switching and shelf settings.

## Impact

- **Database**: Migration `013_standalone_demo_mode.sql` alters `users` (still 17 business tables + `schema_migrations`, 20 validated foreign keys).
- **Backend**: `config`, `domain/account`, `application/account`, `application/admin`, `infra/security`, `infra/persistence/account`, `infra/metrics`, `interfaces/http/{middleware,account,router}`, `interfaces/cli`, `cmd/server`. Total HTTP routes change from 46 to 45 (4 public, 41 authenticated).
- **Frontend**: `api/client.ts`, `types/api.ts`, `session/demoMode.ts`, `App.tsx`, `LoginPage.tsx`, `MePage.tsx`, `DecksSection.tsx`, `DeckLibrary.tsx`, `WordDetail.tsx`, `LookupSheet.tsx`, `CorpusExamples.tsx`, `LibraryPage.tsx`, `CaptureSheet.tsx`, and Vitest suites.
- **Operations & Tests**: `.env.example`, `deploy/docker-compose.yml`, `deploy/DEPLOY.md`, `docs/Architecture.md`, `docs/decisions/0006-open-source-licensing-starter-deck-and-demo-isolation.md`, `docs/testing.md`, `README.md`, `scripts/run_e2e.sh`, `frontend/e2e/smoke.spec.ts`.
