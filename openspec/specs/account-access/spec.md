# Account Access Specification

## Purpose

Defines user authentication, registration gating, JWT-based multi-user isolation, per-IP and per-email rate limiting, and the passwordless Demo sandbox lifecycle.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior. Scheduled Phase 5 changes (isolating official Demo into a standalone instance/database with a persistent demo flag, hourly reset with session invalidation, removing visitor reset, and adding `thoth-server admin demo reset`) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Service health and public auth capability discovery

The system SHALL expose an unauthenticated health endpoint (`GET /api/health`) that reports service health, database connectivity, and whether self-registration and Demo login are enabled.

#### Scenario: Health check returns service capabilities

- **WHEN** a client requests `GET /api/health`
- **THEN** the system returns HTTP `200` with `{status, db, allow_registration, demo_enabled}` without requiring authentication

### Requirement: Email and password authentication with rate limiting

The system SHALL authenticate registered users via `POST /api/auth/login` using normalized email and bcrypt password verification, issuing a signed HS256 JWT (7-day TTL) containing the user ID and role. Login attempts MUST be rate-limited to 20 requests/minute per client IP and 10 requests/minute per normalized email, returning `429 Too Many Requests` with a `Retry-After` header when exceeded.

#### Scenario: Valid credentials issue a JWT

- **WHEN** a user submits valid credentials to `POST /api/auth/login`
- **THEN** the system returns HTTP `200` with `{token, user}` where `user` excludes sensitive fields such as `password_hash`

#### Scenario: Invalid credentials are rejected

- **WHEN** a user submits an unknown email or wrong password to `POST /api/auth/login`
- **THEN** the system returns HTTP `401 Unauthorized` without revealing whether the email exists

#### Scenario: Login rate limit exceeded

- **WHEN** a client exceeds 20 login requests/minute from one IP or 10 requests/minute for one email
- **THEN** the system returns HTTP `429 Too Many Requests` with a `Retry-After` header

### Requirement: Configurable self-registration and startup admin seeding

The system SHALL gate `POST /api/auth/register` behind `ALLOW_REGISTRATION` (default `false`) and rate-limit registration attempts to 10 requests/minute per client IP. At startup, when `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are configured, the system SHALL idempotently ensure the admin account exists without overwriting an existing user's password.

#### Scenario: Registration disabled by default

- **WHEN** `ALLOW_REGISTRATION` is `false` and a client calls `POST /api/auth/register`
- **THEN** the system rejects the request with HTTP `403 Forbidden`

#### Scenario: Registration enabled creates a standard user

- **WHEN** `ALLOW_REGISTRATION` is `true` and a client submits a unique email, valid password, and display name to `POST /api/auth/register`
- **THEN** the system creates a user with role `user` and returns HTTP `201 Created` with `{token, user}`

#### Scenario: Duplicate email rejected on registration

- **WHEN** a client attempts to register an email that already exists
- **THEN** the system rejects the request with HTTP `409 Conflict`

### Requirement: Bearer JWT authentication and strict multi-user isolation

Every authenticated HTTP endpoint SHALL require a valid `Authorization: Bearer <token>` header, derive a positive `user_id` from the verified token claims, and scope all user-owned reads and mutations exclusively to that `user_id`. Repeated authentication failures MUST be rate-limited to 120 requests/minute per client IP.

#### Scenario: Missing or invalid token rejected

- **WHEN** a client calls a protected endpoint without a valid Bearer JWT
- **THEN** the system returns HTTP `401 Unauthorized`

#### Scenario: Authenticated responses are never cached

- **WHEN** a client requests any `/api/*` endpoint through the reverse proxy or PWA
- **THEN** responses are served with `Cache-Control: no-store` and `NetworkOnly` semantics to prevent cross-account cache leakage

### Requirement: Passwordless Demo sandbox access and abuse guards

When `DEMO_USER_EMAIL` is configured (distinct from `SEED_ADMIN_EMAIL`), the system SHALL allow passwordless login via `POST /api/auth/demo` (30 req/min/IP), returning `{token, user, reset}` with `user.is_demo = true`. Password login (`POST /api/auth/login`) MUST be rejected for the Demo email, Demo sessions MUST block photo capture uploads, Vision enhancement, and uncached online TTS, and Demo seeding MUST NOT create mistake or weak-word records.

#### Scenario: Password login blocked for Demo email

- **WHEN** a client attempts `POST /api/auth/login` using the configured `DEMO_USER_EMAIL`
- **THEN** the system rejects the request with HTTP `403 Forbidden`

#### Scenario: Demo login auto-resets after idle timeout

- **WHEN** a client calls `POST /api/auth/demo` and the Demo account has no progress or has been idle for at least `DEMO_RESET_IDLE_MINUTES` (default 15, range 1–1440)
- **THEN** the system resets the Demo user's owned records to the seeded baseline (100-word Dutch Essentials progress, logs, and check-ins, with no mistakes or weak-word state) in a single atomic transaction and returns `reset: true`

#### Scenario: Demo session blocks uploads and paid external APIs

- **WHEN** an authenticated Demo user calls `POST /api/captures` or `POST /api/captures/{id}/enhance`
- **THEN** the system returns HTTP `403 Forbidden`

### Requirement: Manual Demo reset restricted to Demo sessions

The system SHALL expose `POST /api/demo/reset` (rate-limited to 10 requests/minute per user) exclusively for the active Demo account to atomically wipe only the Demo user's owned records and restore seeded demo state.

#### Scenario: Non-demo user cannot trigger Demo reset

- **WHEN** a standard or admin user calls `POST /api/demo/reset`
- **THEN** the system returns HTTP `403 Forbidden`

#### Scenario: Demo user triggers manual reset

- **WHEN** an authenticated Demo user calls `POST /api/demo/reset`
- **THEN** the system resets only the Demo user's owned tables in one transaction and returns HTTP `200` with `{reset: true}`
