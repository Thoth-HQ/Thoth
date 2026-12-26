# Tasks

## 1. Schema and Queries

- [x] 1.1 Add append-only migration `backend/internal/db/migrations/013_standalone_demo_mode.sql` adding `users.is_demo`, `users.demo_session_version`, `users_demo_session_version_check`, `users_demo_role_check`, and partial unique index `idx_users_single_demo`; update `backend/internal/infra/database/postgres_test.go` to test idempotency, defaults, role/version checks, and single-demo uniqueness (keep 17 business tables and 20 validated FKs).
- [x] 1.2 Update `backend/internal/db/queries/account.sql` (replace implicit `EnsureDemoUser` upsert with standalone-safe bootstrap/lookup queries, add `GetDemoSessionVersion`, `FindDemoUser`, `CountNonDemoUsers`, `BumpDemoSessionAndLearnVersion`, and guard `UpdateUserPasswordByEmail` with `AND is_demo = FALSE`) and run `make sqlc`.

## 2. Configuration

- [x] 2.1 Update `backend/internal/infra/config/config.go` to add `DemoMode` (`DEMO_MODE`, default `false`) and `Location` (`Europe/Amsterdam`) to `AdminConfig`, replace `DemoResetIdle` / `DEMO_RESET_IDLE_MINUTES` with `DemoMode`, reject non-empty `DEMO_USER_EMAIL` when `DEMO_MODE=false`, default `DEMO_USER_EMAIL` to `demo@demo.thothlang.app` when `DEMO_MODE=true`, and reject `ALLOW_REGISTRATION=true` or `SEED_ADMIN_*` when `DEMO_MODE=true`; update `backend/internal/infra/config/config_test.go` and verify `go test -race ./internal/infra/config/...`.

## 3. Domain and Demo Persistence

- [x] 3.1 Update `backend/internal/domain/account/{entity,errors,repository}.go` with `DefaultDemoEmail`, `User.DemoSessionVersion`, and `ErrDemoIsolation`; update `backend/internal/application/account/{model,service}.go` to remove `demoLastActive`/`TouchDemoActivity`/idle reset/visitor `ResetDemo`, always read `FindDemoUser` on `LoginDemo`, reject all password logins in `DEMO_MODE=true` with `ErrDemoForbidden` (`403`), reject `is_demo` password logins in non-demo mode with `ErrInvalidCredentials` (`401`), and add `ValidateDemoSession` and `ScheduledResetDemo`.
- [x] 3.2 Update `backend/internal/infra/persistence/account/{postgres,demo}.go` so `EnsureDemoUser` runs under `pg_advisory_xact_lock(hashtext('thoth.demo.bootstrap'))`, fails with `ErrDemoIsolation` if non-demo users exist, reuses or inserts the single `is_demo = true` row, and `ResetDemo` atomically bumps `learn_session_version` and `demo_session_version` (guarded by `is_demo = TRUE`) while deleting only the Demo user's rows and reseeding golden state without mistakes or weak words; update `backend/internal/infra/persistence/account/demo_test.go` and `backend/internal/application/account/service_test.go`.

## 4. JWT Claims, Auth Middleware, Routing, and Metrics

- [x] 4.1 Extend `infrasecurity.TokenClaims` with `IsDemo` (`json:"is_demo,omitempty"`) and `SessionVersion` (`json:"sv,omitempty"`), reject Demo tokens with `sv < 1`, update `backend/internal/interfaces/http/middleware/auth.go` to attach `ClaimsFromContext`, and update `backend/internal/infra/security/security_test.go`.
- [x] 4.2 Update `DemoGuard` in `backend/internal/interfaces/http/middleware/demo.go` to run DB-backed session validation only when `DEMO_MODE=true` (zero DB queries when `DEMO_MODE=false`; reject `is_demo` tokens on non-demo instances with `401 unauthorized`; reject stale/missing `sv` on Demo instances with `401 {"error":"demo_session_reset"}` without incrementing `auth_fail_ip`); update `backend/internal/interfaces/http/middleware/demo_test.go`.
- [x] 4.3 Remove `POST /api/demo/reset`, `limitDemoReset`, `auth.DemoReset`, and the `"demo_reset"` label in `backend/internal/infra/metrics/metrics.go`; apply `BlockDemo` (`403 {"error":"Unavailable in demo mode"}`) to `PUT /api/words/{id}/note`, `POST /api/decks`, `DELETE /api/decks/{id}`, `POST /api/decks/{id}/words`, `DELETE /api/decks/{id}/words/{word_id}`, `POST /api/sentences`, and `DELETE /api/sentences/{id}` (alongside existing `POST /api/captures/enhance`); keep `GET /api/tts/lookup` cached-only in Demo; update `backend/internal/interfaces/http/router/demo_test.go` and `backend/internal/infra/metrics/metrics_test.go` (45 total routes: 4 public, 41 authenticated).

## 5. Hourly On-the-Hour Reset Scheduler

- [x] 5.1 Add `nextDemoReset(now)` and `runDemoResetSchedule(ctx, nowFn, resetFn)` in `backend/cmd/server/main.go`, wired into `serve()` only when `cfg.DemoMode == true` and cleanly cancelled/joined via `sync.WaitGroup`; add deterministic `synctest` and shutdown/goleak tests in `backend/cmd/server/main_test.go`.

## 6. Emergency Admin CLI

- [x] 6.1 Add `thoth-server admin demo reset [--json]` in `backend/internal/interfaces/cli/admin.go`, `backend/internal/application/admin/service.go`, and `backend/cmd/server/main.go` (passing `cfg.DemoMode` and `cfg.Location`), reusing `DemoStore.ResetDemo` and refusing execution unless `DEMO_MODE=true`, zero non-demo users exist, and a single `is_demo = true` user exists; add unit tests in `backend/internal/interfaces/cli/admin_test.go` and DB integration coverage verifying cross-process version bumping.

## 7. Frontend Standalone Demo UI and Auto Re-Entry

- [x] 7.1 Remove `resetDemo` from `frontend/src/api/client.ts` and remove the `Reset demo` button/handlers from `frontend/src/pages/MePage.tsx`; extend `onUnauthorized` with `UnauthorizedReason` (`'unauthorized' | 'demo_session_reset'`); update `frontend/src/pages/LoginPage.tsx` so `demo_enabled === true` displays only Thoth branding and `Try Demo` (no email/password form or registration link) and `demo_enabled !== true` omits `Try Demo`.
- [x] 7.2 Add `frontend/src/session/demoMode.ts` (`DemoModeProvider` / `useIsDemo()`, default `false`), wrap routes in `frontend/src/App.tsx`, and omit persistent free-text and private-deck write controls when `useIsDemo()` is true in `DeckLibrary.tsx`, `WordDetail.tsx`, `LookupSheet.tsx`, `CorpusExamples.tsx`, `LibraryPage.tsx`, and `CaptureSheet.tsx`, rendering `"Unavailable in demo mode"` on `403` responses while preserving Learn, Review, ephemeral drills, Dictionary, Corpus, local Captures, Favorites, Preferences, and public deck switching.
- [x] 7.3 Implement single-retry auto re-entry on `demo_session_reset` in `frontend/src/App.tsx` (stop audio, clear local token/checkpoint/study cache/preferences/extras, await `Promise.allSettled([clearUserPackData(prevId), clearUserCaptures(prevId)])`, call `loginDemo()` once, increment `sessionEpoch` to remount `<AppShell key={`${user.id}:${sessionEpoch}`} />`, navigate to `/`; fall back to `signOut()` on failure); update `frontend/src/api/client.test.ts`, `frontend/src/pages/pages.test.tsx`, and affected component tests.

## 8. Dual-Mode E2E Tests

- [x] 8.1 Update `scripts/run_e2e.sh` and `frontend/e2e/smoke.spec.ts` so the primary backend runs with `DEMO_MODE=false` and `ALLOW_REGISTRATION=true` (verifying `Try Demo` is hidden and pre-creating the user for Capture/TTS tests via `thoth-server admin user create` to stay within registration rate limits), and a second ephemeral standalone Demo database/backend (`DEMO_MODE=true`, `ALLOW_REGISTRATION=false`, dropped in `cleanup()`) runs Demo E2E tests covering passwordless-only `/login`, golden state, absent `Reset demo` button, hidden/rejected free-text writes, and live `thoth-server admin demo reset --json` auto re-entry to `/`.

## 9. Operations and Documentation

- [x] 9.1 Update `.env.example` and `deploy/docker-compose.yml` (replace `DEMO_RESET_IDLE_MINUTES` with `DEMO_MODE`, default `false`).
- [x] 9.2 Update `deploy/DEPLOY.md`, `docs/Architecture.md` (45 routes, migrations `001`–`013`), `docs/decisions/0006-open-source-licensing-starter-deck-and-demo-isolation.md` (mark standalone Demo implemented), `docs/testing.md`, and `README.md` with accurate standalone Demo configuration, hourly reset, `thoth-server admin demo reset`, and removal of visitor reset references.

## 10. Verification

- [x] 10.1 Run `make sqlc`, `make lint`, `make test` (zero skipped Go tests), `make e2e`, `openspec validate --all --strict --no-interactive`, and `git diff --check`, and confirm all checks pass.
- [x] 10.2 (Parent agent) Run an isolated `deploy/restore_drill.sh` smoke test across migrations `001`–`013` (17 business tables + `schema_migrations`, 20 validated FKs) and review the complete diff before archiving.

## Workflow follow-up

- Sync delta specs and archive `standalone-demo-mode` via OpenSpec after review passes.
- Re-run `openspec validate --all --strict --no-interactive` and `make lint`.
- Commit, push `feat/standalone-demo-mode`, and open/link the pull request targeting `master`.
