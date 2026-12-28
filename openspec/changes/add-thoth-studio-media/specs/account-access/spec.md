# Account Access Specification Delta

## MODIFIED Requirements

### Requirement: Passwordless Demo login and abuse guards

When `DEMO_MODE=true`, the system SHALL allow passwordless login solely via `POST /api/auth/demo` (30 req/min/IP), returning `{token, user, reset}` with `user.is_demo = true` and a versioned JWT, and SHALL reject `POST /api/auth/login` with HTTP `403`. Demo UI MUST omit email/password forms. Demo sessions MUST block uploads, cloud Vision, uncached TTS, external Studio URL fetches, word promotion, Studio progress mutations, and persistent free-text or private-deck writes.

#### Scenario: Password login blocked in standalone Demo mode

- **WHEN** `DEMO_MODE` is `true` and a client calls `POST /api/auth/login`
- **THEN** the system rejects the request with HTTP `403 Forbidden`

#### Scenario: Demo login issues a versioned Demo session without idle reset

- **WHEN** `DEMO_MODE` is `true` and a client calls `POST /api/auth/demo`
- **THEN** the system returns HTTP `200` with `{token, user, reset}` containing `user.is_demo = true` and a JWT carrying `is_demo: true` and the current `demo_session_version` without resetting on idle timeout

#### Scenario: Demo session blocks uploads, paid APIs, and persistent free-text writes

- **WHEN** an authenticated Demo user calls `POST /api/captures/enhance`, `PUT /api/words/{id}/note`, `POST /api/decks`, `DELETE /api/decks/{id}`, `POST /api/decks/{id}/words`, `DELETE /api/decks/{id}/words/{word_id}`, `POST /api/sentences`, or `DELETE /api/sentences/{id}`
- **THEN** the system returns HTTP `403 Forbidden` with `{"error":"Unavailable in demo mode"}`

#### Scenario: Demo session blocks Studio writes and external URL fetches

- **WHEN** an authenticated Demo user calls `POST /api/words/promote`, `POST /api/studio/fetch-url`, or `PUT /api/studio/items/{id}/progress`
- **THEN** the system returns HTTP `403 Forbidden` with `{"error":"Unavailable in demo mode"}`

### Requirement: Hourly scheduled Demo reset and session invalidation

In `DEMO_MODE=true`, the server SHALL reset the single `is_demo = true` account at every top-of-the-hour (`:00:00`) boundary in one atomic transaction that increments `demo_session_version` and `learn_session_version`, wipes Demo-owned rows (including `user_studio_progress`), and reseeds golden baseline state with no mistakes or weak words. Stale Demo JWTs MUST return HTTP `401` (`{"error":"demo_session_reset"}`) without consuming `auth_fail_ip` rate limits.

#### Scenario: Hourly reset invalidates active Demo sessions

- **WHEN** the scheduled `:00:00` reset completes and a client sends a request with a previously issued Demo JWT
- **THEN** the server rejects the request with HTTP `401` and `{"error":"demo_session_reset"}`

#### Scenario: Frontend clears local state and auto re-enters Home after reset

- **WHEN** an active Demo client receives HTTP `401` with `{"error":"demo_session_reset"}`
- **THEN** the client stops audio, clears local Demo caches (packs, captures, checkpoints, preferences, extras), calls `POST /api/auth/demo` once, remounts app state, and navigates to `/`

#### Scenario: Demo JWT rejected on non-demo instance

- **WHEN** a token carrying `is_demo: true` is sent to an instance running with `DEMO_MODE=false`
- **THEN** the server rejects the request with HTTP `401 Unauthorized` without querying the database
