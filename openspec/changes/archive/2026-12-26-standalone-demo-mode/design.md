# Design

## Context

See [proposal.md](./proposal.md) for motivation and scope. On `master` (`7c3045c`), Demo mode is enabled implicitly by setting `DEMO_USER_EMAIL`, adopts pre-existing accounts on email collision via `INSERT ... ON CONFLICT (email) DO NOTHING`, tracks idle time in memory (`DEMO_RESET_IDLE_MINUTES`), exposes `POST /api/demo/reset` to visitors, and issues HS256 JWTs containing only `{user_id, role}`. Because `thoth-server admin` runs in a separate OS process, invalidating active Demo sessions requires database-backed version state.

Existing architectural boundaries remain unchanged: [ADR 0006](../../../docs/decisions/0006-open-source-licensing-starter-deck-and-demo-isolation.md) (updated as part of this change to mark standalone Demo isolation implemented), [ADR 0008](../../../docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md) (`100dvh`, single `<audio>`, `/api/*` `NetworkOnly` + `no-store`, concise English UI), and [ADR 0009](../../../docs/decisions/0009-local-capture-history-and-transient-vision.md) (device-local captures, stateless Vision).

## Goals / Non-Goals

**Goals:**
- Guarantee that a Demo instance never coexists with or hijacks non-demo accounts, both at config validation and inside the bootstrap transaction.
- Make hourly and emergency CLI resets atomically restore the golden Demo state and invalidate all active Demo JWTs across processes and clients.
- Block persistent user-authored free text and private-deck mutations in Demo sessions while preserving core study, lookup, local capture, preference, and public deck flows.
- Keep standard self-hosted instances (`DEMO_MODE=false`) free of Demo accounts, Demo UI, and extra per-request database queries.

**Non-Goals:**
- Keeping backward compatibility with `DEMO_RESET_IDLE_MINUTES`, `POST /api/demo/reset`, or mixed-user Demo databases.
- Introducing external job schedulers, Redis, or new container services.
- Disabling ephemeral text inputs (Spelling, Verbs, Cloze, Dictionary lookup) or server-stored boolean/enum controls (Favorites, Preferences, public deck selection).

## Decisions

### 1. Schema Extension (`013_standalone_demo_mode.sql`)

Append migration `013_standalone_demo_mode.sql` altering `users`:
- `is_demo BOOLEAN NOT NULL DEFAULT FALSE`
- `demo_session_version INTEGER NOT NULL DEFAULT 1`
- `CONSTRAINT users_demo_session_version_check CHECK (demo_session_version >= 1)`
- `CONSTRAINT users_demo_role_check CHECK (NOT is_demo OR role = 'user')`
- `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_demo ON users (is_demo) WHERE is_demo = TRUE`

Total schema stays at 17 business tables plus `schema_migrations` and 20 validated foreign keys. Migration `013` is idempotent (`ADD COLUMN IF NOT EXISTS`, `CREATE UNIQUE INDEX IF NOT EXISTS`, guarded constraint creation via `pg_constraint` check).

**Alternative rejected:** Storing Demo state in a separate table or in-memory atomic counter. In-memory state fails cross-process invalidation from `thoth-server admin demo reset`, and a separate table adds unnecessary joins on the hot auth path.

### 2. Explicit Configuration & Standalone Bootstrap Isolation

- Add `DemoMode bool` (`DEMO_MODE`, default `false`) and `Location *time.Location` (`Europe/Amsterdam`) to `infraconfig.AdminConfig`.
- Replace `Config.DemoResetIdle` with `Config.DemoMode`; delete `DEMO_RESET_IDLE_MINUTES` parsing.
- Validation rules:
  - When `DEMO_MODE=false`: reject non-empty `DEMO_USER_EMAIL` (`"DEMO_USER_EMAIL requires DEMO_MODE=true"`).
  - When `DEMO_MODE=true`: reject `ALLOW_REGISTRATION=true` and reject non-empty `SEED_ADMIN_EMAIL` or `SEED_ADMIN_PASSWORD`. Default `DEMO_USER_EMAIL` to `demo@demo.thothlang.app` (`domainaccount.DefaultDemoEmail`), normalize via `NormalizeEmail`, and validate email format.
- Add `domainaccount.ErrDemoIsolation` (startup error).
- `DemoStore.EnsureDemoUser(ctx, email, passwordHash, displayName)` executes in one short transaction:
  1. Acquire `pg_advisory_xact_lock(hashtext('thoth.demo.bootstrap'))`.
  2. Count non-demo users (`SELECT count(*) FROM users WHERE is_demo = FALSE`). If `> 0`, return `ErrDemoIsolation` (fail startup loudly without modifying any row).
  3. Look up existing `is_demo = TRUE` row. If present, update `email` only if different (returning the row with its current `demo_session_version`). Otherwise insert `role = 'user', is_demo = TRUE, demo_session_version = 1`.
- Guard `UpdateUserPasswordByEmail` in `backend/internal/db/queries/account.sql` with `AND is_demo = FALSE` so admin password resets can never target a Demo user row.
- In `application/account/service.go`:
  - `Login` rejects all password logins when `s.DemoEnabled()` (`DEMO_MODE=true`) with `ErrDemoForbidden` (`403`) cleanly (no password oracle exists because all password logins are disabled on a Demo instance). When `!s.DemoEnabled()`, if `credentials.User.IsDemo` is true, return `ErrInvalidCredentials` (`401`).
  - `Register` stays gated by `ALLOW_REGISTRATION` (`false` in `DEMO_MODE=true`).

**Alternative rejected:** Silently adopting an existing user matching `DEMO_USER_EMAIL` or allowing mixed Demo/real accounts in `DEMO_MODE=true`. Rejected due to account-takeover and reset blast-radius risks.

### 3. JWT Claims & Cross-Process Session Invalidation

- Extend `infrasecurity.TokenClaims`:
  - `IsDemo bool` (`json:"is_demo,omitempty"`)
  - `SessionVersion int32` (`json:"sv,omitempty"`)
- `JWTManager.Issue(user)` sets `IsDemo: true, SessionVersion: user.DemoSessionVersion` when `user.IsDemo` (requiring `DemoSessionVersion >= 1`), and leaves both omitted for standard users.
- `JWTManager.ParseToken` rejects tokens where `claims.IsDemo && claims.SessionVersion < 1`.
- `interfaces/http/middleware/auth.go` stores parsed `TokenClaims` in context (`ClaimsFromContext`) alongside `UserIDFromContext`.
- `AuthWithRateLimit` runs first (validating signature and expiration and rate-limiting invalid signatures under `auth_fail_ip`), then `DemoGuard` executes `validateDemoSession(ctx, uid, claims.IsDemo, claims.SessionVersion)`:
  - When `DEMO_MODE=false`: zero DB queries. If `claims.IsDemo`, return HTTP `401 {"error":"unauthorized"}`. Otherwise pass through untouched.
  - When `DEMO_MODE=true`: query `SELECT demo_session_version FROM users WHERE id = $1 AND is_demo = TRUE` (indexed PK lookup).
    - If row not found or `!claims.IsDemo` or `claims.SessionVersion != currentVersion`: return HTTP `401 {"error":"demo_session_reset"}` without incrementing `auth_fail_ip`.
    - On match: attach `WithDemo(ctx, true)` and pass through.
- `LoginDemo` always reads the current Demo row from PostgreSQL (`FindDemoUser`) before issuing the JWT so a reset performed by `thoth-server admin demo reset` is immediately reflected on the next login. Remove `demoLastActive` and `TouchDemoActivity`.

**Alternative rejected:** Keeping a process-local `demoSessionVersion` cache. Rejected because out-of-process CLI resets would not invalidate running server tokens until restart.

### 4. Hourly On-the-Hour Reset Scheduler & Atomic `ResetDemo` Transaction

- `ResetDemo(ctx, userID, now)` transaction order:
  1. `pg_advisory_xact_lock(hashtext('thoth.demo.reset'), hashtext($1::bigint::text))`
  2. `LockUserDeckSettings(userID)`
  3. `UPDATE users SET learn_session_version = learn_session_version + 1, demo_session_version = demo_session_version + 1 WHERE id = $1 AND is_demo = TRUE RETURNING demo_session_version` (0 rows returns `ErrDemoForbidden`).
  4. Delete user-owned rows across all 11 tables (`review_logs`, `study_operations`, `sprint_sessions`, `daily_checkins`, `user_word_notes`, `user_favorite_examples`, `capture_daily_usage`, `user_progress`, `user_deck_settings`, `user_preferences`, `decks WHERE owner_user_id = $1 AND is_public = FALSE`).
  5. Re-seed preferences, active deck (`dutch-essentials` preferred), 6 learned + 2 mastered words (no mistakes/weak words), 9 Amsterdam-date check-ins (4-day streak), 3 favorite examples, 2 notes.
  - Note: Does not call external HTTP services. Preserves `words.id` and public decks. Always sets `is_demo = TRUE` guard on the version bump so a non-demo row can never be wiped even if miscalled.
- Scheduler in `backend/cmd/server/main.go`:
  - `nextDemoReset(now time.Time) time.Time` returns `now.UTC().Truncate(time.Hour).Add(time.Hour)` (matches `:00:00` in both UTC and `Europe/Amsterdam` including DST transitions).
  - `runDemoResetSchedule(ctx, nowFn, resetFn)` uses `time.NewTimer(next.Sub(now))`, calls `resetFn(ctx, nowFn().UTC())` when fired, logs structured info/warn on success/failure (never crashes the server on transient DB errors), resets the timer for the next boundary, and returns immediately when `ctx` is cancelled.
  - Wired into `serve()` via `wg.Go(...)` only when `cfg.DemoMode == true`; shutdown cancels `ctx` and joins via `wg.Wait()` (zero `goleak`).
  - Keep `serve()` testable by passing optional `demoReset func(context.Context, time.Time) error` (or a small options struct / variadic hook).

### 5. Emergency Admin CLI (`thoth-server admin demo reset [--json]`)

- Extend `interfaces/cli/admin.go` usage and parser with `demo reset` (`--json` supported; `AdminNeedsDatabase` returns `true` for `demo reset`).
- Add `DemoReset(ctx)` method to `application/admin.Service` using an injected `DemoResetter` port (implemented by `infraaccount.DemoStore` when `cfg.DemoMode == true`, or a guard returning `ErrDemoDisabled` when `false`).
- Validate strictly before calling `ResetDemo`:
  1. `cfg.DemoMode` MUST be `true` (otherwise exit `1`, `"Demo mode is disabled"`).
  2. `CountNonDemoUsers` MUST be `0` (otherwise exit `1`, `"Demo reset refused: non-demo users exist"`).
  3. Find the single `is_demo = TRUE` user row (otherwise exit `1`, `"Demo user not found"`).
- Call `ResetDemo(ctx, demoUser.ID, time.Now().UTC())`.
- Output:
  - `--json`: `{"reset":true,"user_id":<id>,"session_version":<new_version>}`
  - text: `Demo user <id> reset (session version <new_version>)`
- Because `runAdmin` constructs `DemoStore` with `cfg.Location` (`Europe/Amsterdam`), seeded check-in dates match the server exactly.

### 6. Demo Free-Text & Route Restrictions

- Remove `POST /api/demo/reset`, `limitDemoReset`, `auth.DemoReset`, `Service.ResetDemo` (visitor path), and `"demo_reset"` from `inframetrics` `apiRateLimited` labels. Total HTTP routes drop from 46 to **45** (4 public, 41 authenticated).
- Apply `interfaceshttpmiddleware.BlockDemo` (`403 {"error":"Unavailable in demo mode"}`) to:
  - `PUT /api/words/{id}/note`
  - `POST /api/decks`
  - `DELETE /api/decks/{id}`
  - `POST /api/decks/{id}/words`
  - `DELETE /api/decks/{id}/words/{word_id}`
  - `POST /api/sentences`
  - `DELETE /api/sentences/{id}`
  - `POST /api/captures/enhance` (existing)
- Keep `GET /api/tts/lookup` cached-only in Demo (existing) and keep `GET` reads for seeded notes/sentences/decks, `PATCH /api/preferences`, `PATCH /api/decks/{id}/settings`, and `DELETE /api/decks/{id}/shelf` enabled for public decks (no free text). Keep `PATCH /api/words/{id}/flags` (favorites/mastered), Learn, Review, Practice drills, Dictionary, Corpus, local Captures (`POST /api/captures/match` read-only), and Export enabled.
- Frontend `DemoModeContext` (`frontend/src/session/demoMode.ts` exposing `DemoModeProvider` and `useIsDemo()`, default `false` so isolated component tests keep standard controls):
  - `App.tsx` wraps routes in `<DemoModeProvider value={Boolean(user?.is_demo)}>`.
  - `LoginPage.tsx`: when `demo_enabled === true`, display only the Thoth heading/logo and the `Try Demo` button (omit email/password inputs, `Sign in`, and `Create an account`). When `demo_enabled !== true`, omit `Try Demo` and keep standard sign-in/optional registration.
  - `MePage.tsx`: remove `Reset demo` button, `resetting`, `resetError`, `handleResetDemo`, and `resetDemo` import. Remove `resetDemo` from `frontend/src/api/client.ts`.
  - `DeckLibrary.tsx`: when `useIsDemo()`, hide `New deck` button and creation form, and hide custom-deck `Delete` button.
  - `WordDetail.tsx`: when `useIsDemo()`, omit `Add to deck` button on `WordHead`, omit sentence bookmark button in `WordExampleRow`, and make `WordNoteCard` read-only (hide `Edit`/`Add note` button and editor; render only when `savedNote` is non-empty).
  - `LookupSheet.tsx`: when `useIsDemo()`, omit `Add to deck` button.
  - `CorpusExamples.tsx`: when `useIsDemo()`, omit sentence bookmark button.
  - `LibraryPage.tsx`: when `useIsDemo()`, omit `Add ... to deck` button in `Words`, `Remove` button in `SavedSentences`, and `Clear` button in `WordNotes`.
  - `CaptureSheet.tsx`: when `useIsDemo()`, omit the `Add ... words` / target deck footer in `CaptureDetailSheet` while keeping local OCR, editing text locally in IndexedDB, viewing, and deleting local captures working.
  - Any `403` surfaced by blocked handlers renders `"Unavailable in demo mode"`.

### 7. Frontend Auto Re-Entry on `demo_session_reset`

- Extend `onUnauthorized` in `frontend/src/api/client.ts` to accept `(reason: UnauthorizedReason) => void` where `UnauthorizedReason = 'unauthorized' | 'demo_session_reset'`.
- Inside `send()`, when `response.status === 401 && logoutOnUnauthorized && generation === authGeneration`, parse `await response.clone().json().catch(() => null)` and emit `'demo_session_reset'` iff `payload?.error === 'demo_session_reset'`, otherwise `'unauthorized'`. Call `clearToken()` before notifying listeners.
- In `App.tsx`:
  - Track `demoReentryInFlight = useRef(false)` and `sessionEpoch` state (`useState(0)`), keying `<AppShell key={`${user.id}:${sessionEpoch}`} />` so every page and hook fully resets on re-entry.
  - On `onUnauthorized(reason)`:
    - If `reason === 'demo_session_reset' && user?.is_demo && !demoReentryInFlight.current`:
      1. Set `demoReentryInFlight.current = true`.
      2. Capture `prevUserId = user.id`. Stop audio, clear token/learn checkpoint/study cache/preferences/extras (`setExtrasUser(null)`).
      3. `await Promise.allSettled([clearUserPackData(prevUserId), clearUserCaptures(prevUserId)])`.
      4. Call `const fresh = await loginDemo()` once.
      5. On success: `signIn(fresh)`, increment `sessionEpoch`, `navigate('/', { replace: true })`.
      6. On failure: complete `signOut()` (returns visitor to `/login`).
      7. Reset `demoReentryInFlight.current = false` in `finally`.
    - If `demoReentryInFlight.current` is already true, ignore duplicate concurrent `401` events.
    - Otherwise execute standard `signOut()`.

### 8. Dual-Mode E2E Verification (`scripts/run_e2e.sh` & `frontend/e2e/smoke.spec.ts`)

- Keep the primary backend on `18080` / preview `4173` with `DEMO_MODE=false` and `ALLOW_REGISTRATION=true` for standard tests (including verifying `LoginPage` omits `Try Demo`). Pre-create the user for the standard Capture and TTS fallback tests via `thoth-server admin user create` so tests stay well under the 10 req/min/IP registration limit.
- Spin up a second ephemeral database (e.g., `thoth_e2e_demo` on the same PostgreSQL host, dropped in `cleanup()`), a standalone Demo backend (`DEMO_MODE=true`, `ALLOW_REGISTRATION=false`, `DEMO_USER_EMAIL=demo@example.invalid`, port `18081`), and a second Vite preview (`4174`, `E2E_DEMO_BASE_URL`).
- Run Demo E2E tests against `E2E_DEMO_BASE_URL`:
  1. Verify `/login` renders `Try Demo` with zero email/password inputs and no registration link across mobile/desktop viewports.
  2. Click `Try Demo`, verify golden Home state (`Learn > 0`, `Review > 0`), `/me` (`4 day streak`, no `Reset demo` button), hidden free-text write controls (`New deck`, `Add note`/`Edit`, bookmark button, `Add to deck`), and `403` rejection on direct `POST /api/decks` / `PUT /api/words/{id}/note` / `POST /api/sentences`.
  3. Trigger real `thoth-server admin demo reset --json` against the Demo database, trigger an authenticated action (or reload/request), and verify automatic `401 demo_session_reset` → local cache clear → `POST /api/auth/demo` re-entry → navigation back to `/` Home with fresh session state.

## Risks / Trade-offs

- **Per-request PK lookup in `DEMO_MODE=true`** → Single indexed lookup on a 1-row `users` table; zero queries when `DEMO_MODE=false`.
- **In-flight writes right at `:00:00`** → Serialized cleanly by `thoth.demo.reset` advisory lock + `LockUserDeckSettings`; any write after reset observes the bumped `demo_session_version` / `learn_session_version` and receives `401` or `409`.
- **Auto re-entry rate limit (`30/min/IP` on `/api/auth/demo`)** → Multiple visitors behind one NAT resetting simultaneously at `:00:00` could briefly hit `429` if >30 visitors share an IP; client falls back cleanly to `/login` where clicking `Try Demo` retries. Documented trade-off for single-host Demo.
- **Uniqueness index migration on legacy DBs that had multiple non-demo rows** → `is_demo` defaults to `FALSE`, so existing rows are unaffected by `WHERE is_demo = TRUE`. Operators migrating an old mixed DB to standalone Demo must deploy a fresh dedicated DB (enforced by startup `ErrDemoIsolation`).

## Migration Plan

1. **Standard self-hosted instances**: Remove `DEMO_USER_EMAIL` and `DEMO_RESET_IDLE_MINUTES` from `.env` (keep `DEMO_MODE=false`, the default). Upgrade normally; migration `013` adds columns with safe defaults (`is_demo=FALSE`, `demo_session_version=1`).
2. **Official standalone Demo (`demo.thothlang.app`)**: Provision a separate empty PostgreSQL database and Compose project with `DEMO_MODE=true`, `ALLOW_REGISTRATION=false`, empty `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`, and optional `DEMO_USER_EMAIL` (defaults to `demo@demo.thothlang.app`). Startup migrates, seeds `Dutch Essentials`, creates the single `is_demo = TRUE` user, seeds golden state, and starts the hourly `:00:00` reset worker.
3. **Rollback**: Restore the pre-upgrade dump with the matching prior backend image (migration `013` is additive, so rolling back only matters if reverting code that relies on `DEMO_MODE`).
