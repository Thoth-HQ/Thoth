# Account Access Delta Specification

## MODIFIED Requirements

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
