# 0001: Go 4-Layer Modular Monolith and Allowed Exceptions

- **Status**: `Reconstructed` (engineering exceptions confirmed 2026-12-25)
- **Date**: 2026-12-25

## Context

Thoth serves vocabulary study, dictionary lookup, corpus search, photo capture, and admin operations from a single Go binary (`CGO_ENABLED=0`) backed by PostgreSQL 16 on a 2 vCPU / 4 GB host. As domains grew from 4 to 6 (`account`, `srs`, `dictionary`, `study`, `corpus`, `capture` plus `admin`), strict textbook wording ("zero external imports in `domain`", "all SQL via `sqlc`") diverged from pragmatic implementations.

- **Original historical motivation for the 4-layer DDD split**: `Unknown / Pending Confirmation`.

## Decision

Keep a single-binary Go 4-layer modular monolith (`domain` → `application` → `infra` → `interfaces`) using `pgx/v5` and `sqlc`, with three explicitly bounded exceptions:

1. **`domain` pure-computation exception**: `domain/*` remains strictly isolated from `pgx`, `sqlc`, `net/http`, filesystem, and HTTP JSON tags, but may import side-effect-free pure computation libraries (`go-fsrs/v4`, `golang.org/x/text` Unicode normalization).
2. **`interfaces/http` cross-cutting exception**: HTTP handlers and middleware may depend on cross-cutting auth, structured logging, rate-limiting, and Prometheus metrics utilities.
3. **`infra/persistence` SQL exception**: Standard business queries default to `sqlc`; bootstrap, starter seeding (`persistence/admin/starter.go`), bulk imports, and Demo reset (`persistence/account/demo.go`) may use parameterized `pgx` SQL directly. All DB transactions and lock orders remain inside `internal/infra/persistence/*`.

Zero CGO (`CGO_ENABLED=0`) remains mandatory for static Linux builds.

## Alternatives Considered

- **Original MVP alternatives**: `Unknown / Pending Confirmation` (micro-services and external message queues were not adopted; no verifiable record proves they were formally benchmarked at inception).
- **Strict zero-dependency `domain` with thin wrappers around `go-fsrs/v4` and `x/text`** — Rejected in 2026-12 review as boilerplate with no isolation benefit.
- **100% `sqlc` with no direct `pgx` SQL** — Rejected in 2026-12 review because dynamic batch seeding and multi-table Demo reset are clearer as parameterized `pgx` SQL.
- **Dropping layered boundaries entirely** — Rejected because domain unit tests and transaction centralization rely on the 4-layer split.

## Consequences

- **Good**: Direct single-database transactions, fast in-memory domain tests, static zero-CGO deployment, and honest architectural rules matching code reality.
- **Bad**: Exceptions require code-review discipline so unrelated infrastructure imports do not leak into `domain` or `application`.
- **Neutral**: Cross-domain coordination happens via application services or persistence transactions rather than an event bus.

## References

- [docs/Architecture.md](../Architecture.md#2-backend-modular-monolith--allowed-exceptions)
- [AGENTS.md](../../AGENTS.md#3-go-backend-boundaries--allowed-exceptions)
- Commits `8e4f90b`, `1409558`, `34ccf50`
