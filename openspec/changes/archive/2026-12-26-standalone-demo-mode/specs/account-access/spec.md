# Spec Delta

## MODIFIED Requirements

### Requirement: Service health and public auth capability discovery

The system SHALL expose an unauthenticated health endpoint (`GET /api/health`) that reports service health, database connectivity, and whether self-registration and standalone Demo mode are enabled.

#### Scenario: Health check returns service capabilities

- **WHEN** a client requests `GET /api/health`
- **THEN** the system returns HTTP `200` with `{status, db, allow_registration, demo_enabled}` without requiring authentication, where `demo_enabled` is `true` only when `DEMO_MODE=true`

## ADDED Requirements

### Requirement: Standalone Demo configuration and startup isolation

Demo mode SHALL be disabled unless `DEMO_MODE=true`. When `DEMO_MODE=false`, non-empty `DEMO_USER_EMAIL` MUST fail startup. When `DEMO_MODE=true`, `ALLOW_REGISTRATION=true`, `SEED_ADMIN_*`, or any existing `is_demo = false` user MUST fail startup without modifying accounts.

#### Scenario: Non-demo instance rejects Demo configuration

- **WHEN** `DEMO_MODE` is `false` (default) and `DEMO_USER_EMAIL` is non-empty
- **THEN** server startup fails and standard instances started without `DEMO_USER_EMAIL` report `demo_enabled: false`

#### Scenario: Standalone Demo refuses startup with non-demo users or conflicting settings

- **WHEN** `DEMO_MODE` is `true` and `ALLOW_REGISTRATION=true`, `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD` are set, or any `users` row has `is_demo = false`
- **THEN** server startup fails without modifying existing accounts

### Requirement: Passwordless Demo login and abuse guards

When `DEMO_MODE=true`, the system SHALL allow passwordless login solely via `POST /api/auth/demo` (30 req/min/IP), returning `{token, user, reset}` with `user.is_demo = true` and a versioned JWT, and SHALL reject `POST /api/auth/login` with HTTP `403`. Demo UI MUST omit email/password forms. Demo sessions MUST block uploads, cloud Vision, uncached TTS, and persistent free-text or private-deck writes.

#### Scenario: Password login blocked in standalone Demo mode

- **WHEN** `DEMO_MODE` is `true` and a client calls `POST /api/auth/login`
- **THEN** the system rejects the request with HTTP `403 Forbidden`

#### Scenario: Demo login issues a versioned Demo session without idle reset

- **WHEN** `DEMO_MODE` is `true` and a client calls `POST /api/auth/demo`
- **THEN** the system returns HTTP `200` with `{token, user, reset}` containing `user.is_demo = true` and a JWT carrying `is_demo: true` and the current `demo_session_version` without resetting on idle timeout

#### Scenario: Demo session blocks uploads, paid APIs, and persistent free-text writes

- **WHEN** an authenticated Demo user calls `POST /api/captures/enhance`, `PUT /api/words/{id}/note`, `POST /api/decks`, `DELETE /api/decks/{id}`, `POST /api/decks/{id}/words`, `DELETE /api/decks/{id}/words/{word_id}`, `POST /api/sentences`, or `DELETE /api/sentences/{id}`
- **THEN** the system returns HTTP `403 Forbidden` with `{"error":"Unavailable in demo mode"}`

### Requirement: Hourly scheduled Demo reset and session invalidation

In `DEMO_MODE=true`, the server SHALL reset the single `is_demo = true` account at every top-of-the-hour (`:00:00`) boundary in one atomic transaction that increments `demo_session_version` and `learn_session_version`, wipes Demo-owned rows, and reseeds golden baseline state with no mistakes or weak words. Stale Demo JWTs MUST return HTTP `401` (`{"error":"demo_session_reset"}`) without consuming `auth_fail_ip` rate limits.

#### Scenario: Hourly reset invalidates active Demo sessions

- **WHEN** the scheduled `:00:00` reset completes and a client sends a request with a previously issued Demo JWT
- **THEN** the server rejects the request with HTTP `401` and `{"error":"demo_session_reset"}`

#### Scenario: Frontend clears local state and auto re-enters Home after reset

- **WHEN** an active Demo client receives HTTP `401` with `{"error":"demo_session_reset"}`
- **THEN** the client stops audio, clears local Demo caches (packs, captures, checkpoints, preferences, extras), calls `POST /api/auth/demo` once, remounts app state, and navigates to `/`

#### Scenario: Demo JWT rejected on non-demo instance

- **WHEN** a token carrying `is_demo: true` is sent to an instance running with `DEMO_MODE=false`
- **THEN** the server rejects the request with HTTP `401 Unauthorized` without querying the database

### Requirement: Emergency Demo reset Admin CLI

The system SHALL provide `thoth-server admin demo reset [--json]` to invoke the same atomic `ResetDemo` transaction for emergency recovery. The command MUST succeed only when `DEMO_MODE=true`, zero non-demo users exist, and a single `is_demo = true` user exists; otherwise it MUST exit non-zero without mutating any data.

#### Scenario: Admin CLI resets standalone Demo and invalidates live tokens

- **WHEN** an operator runs `thoth-server admin demo reset --json` against a `DEMO_MODE=true` database
- **THEN** the command resets Demo data, increments `demo_session_version`, prints `{reset: true, user_id, session_version}`, exits `0`, and immediately causes active server JWTs from the prior version to fail with `401 {"error":"demo_session_reset"}`

#### Scenario: Admin CLI refuses non-demo instances

- **WHEN** an operator runs `thoth-server admin demo reset` with `DEMO_MODE=false` or when any non-demo user exists
- **THEN** the command exits non-zero and leaves the database unchanged

## REMOVED Requirements

### Requirement: Passwordless Demo sandbox access and abuse guards

**Reason**: Mixed-instance `DEMO_USER_EMAIL` activation allowed email-collision adoption and idle-timeout resets.
**Migration**: Replaced by `Standalone Demo configuration and startup isolation` and `Passwordless Demo login and abuse guards` using explicit `DEMO_MODE=true` and hourly resets.

### Requirement: Manual Demo reset restricted to Demo sessions

**Reason**: Concurrent visitors sharing the public Demo could wipe each other's active sessions, and idle-timeout resets were unpredictable.
**Migration**: Remove `POST /api/demo/reset`, the `demo_reset` rate-limit metric, `DEMO_RESET_IDLE_MINUTES`, and the `Me` page `Reset demo` button. Use the hourly `:00:00` scheduled reset or `thoth-server admin demo reset` for emergency recovery.
