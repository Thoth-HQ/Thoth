# AGENTS.md — Thoth Engineering & Collaboration Rules

Thoth is a self-hosted Dutch vocabulary trainer (Go backend, PostgreSQL 16, React PWA, Python offline ETL). Read only the authoritative documents relevant to your task instead of loading the entire repository up front.

## 1. Authoritative Sources of Truth

- **Behavioral specs**: `openspec/specs/` (OpenSpec baseline; see [openspec/config.yaml](openspec/config.yaml))
- **System & database architecture (As-Is)**: [docs/Architecture.md](docs/Architecture.md)
- **Architectural decisions (ADRs)**: [docs/decisions/README.md](docs/decisions/README.md)
- **Testing map**: [docs/testing.md](docs/testing.md) (see also [Makefile](Makefile) and `.github/workflows/ci.yml`)
- **Deployment, backup & recovery**: [deploy/DEPLOY.md](deploy/DEPLOY.md)

## 2. Long-Term Engineering Guardrails

1. **Secrets & runtime data**: Never commit `.env`, `data/`, `.apkg`, `.sqlite*`, `.mp3`, `.dump`, or private credentials. Never hardcode or log passwords, JWT secrets, or API keys.
2. **Multi-user isolation**: Every user-initiated read or write MUST scope queries and mutations by `user_id` derived from the JWT middleware—never trust a client-supplied `user_id`. Keep unauthenticated auth flows, controlled Admin CLI commands, migrations, public content imports, and background cleanup jobs explicitly separated from user-scoped paths.
3. **Append-only migrations**: SQL files in `backend/internal/db/migrations/` are immutable once applied. Always add a new numbered migration for schema changes.
4. **Public vocabulary identity**: Public content imports and starter seeding MUST merge idempotently by `slug`/`lemma` and NEVER `DROP`, `TRUNCATE`, or renumber `words.id` (preserving `user_progress` foreign keys).
5. **Offline LLM cost cap**: `scripts/enrich_words.py` MUST retain its default `--limit 20` safeguard. Never run full-corpus LLM enrichment without explicit budget approval.
6. **Transaction boundaries**: Never invoke external HTTP services (TTS, Vision, LLM) inside a PostgreSQL transaction. Keep DB transactions short and follow the lock orders documented in [docs/Architecture.md](docs/Architecture.md).
7. **Zero CGO**: Backend code MUST compile as a static Linux binary with `CGO_ENABLED=0`.
8. **iOS PWA constraints**: Use `100dvh` (never `100vh`); reuse a single global `<audio>` element unlocked on the first user gesture (never `new Audio()` on word switch); keep `/api/*` on `NetworkOnly` with `Cache-Control: no-store`.

## 3. Go Backend Boundaries & Allowed Exceptions

The backend is a 4-layer modular monolith (`domain` → `application` → `infra` → `interfaces`) organized by domain under `backend/internal/`:

- **`domain`**: Pure entities, value objects, domain rules, and repository interfaces. Strictly NO `pgx`, `sqlc`, `net/http`, filesystem, or HTTP JSON tags. **Allowed exception**: side-effect-free pure computation libraries (e.g., `go-fsrs/v4`, `golang.org/x/text` Unicode normalization).
- **`application`**: Use-case orchestration with constructor-injected ports; explicit `OccurredAt` and `OperationKey` parameters. No `pgx.Tx` or SQL.
- **`infra`**: Database pool, migrations, security, external clients, and `persistence/*`. All transactions and lock ordering live in `persistence/*`. **Allowed exception**: prefer `sqlc` for standard business queries; bootstrap, starter seeding, bulk imports, and Demo reset may use parameterized `pgx` SQL.
- **`interfaces`**: HTTP handlers/DTOs (`chi`), middleware, and Admin CLI. **Allowed exception**: HTTP handlers and middleware may depend on cross-cutting auth, logging, rate-limiting, and metrics utilities.

## 4. Shared UI & Copy Guardrails

- **Bilingual UI**: Use concise English (default `en`) or Simplified Chinese (`zh`) for navigation, headings, buttons, preferences, and errors. The single Language setting controls UI and translations. Fall back to English for each missing or blank Chinese field. Dutch is reserved for target vocabulary, `de`/`het` articles, grammar forms, and example sentences.
- **Minimalist, zero-filler copy**: Keep screens airy and sparse. Do not add secondary explanatory subtitles under headings, cards, or preference rows (keep settings single-row: label left, value or toggle right).
- **No concatenated middle-dot metadata**: Never use `xxx · xxx` metadata strings in UI copy. Middle dots are permitted only inside authentic Dutch syllable breaks (e.g., `voor·be·rei·ding`).
- **No internal terminology**: Never expose backend or implementation details in UI text (such as `Europe/Amsterdam`, `Stage 0`, `FSRS`, pack versions, or byte sizes).
- **Screen-specific constraints**: Keep the Home sunrise sky unobstructed above `Check in` / `Learn` / `Review` (no CEFR level badges or corner chips); keep the inline Delft-blue `de` article pill beside the headword in Learn without synthetic stage-switcher bars; omit language-level or definition-mode selectors from Preferences.

## 5. Local Verification Entrypoints

Run the relevant [Makefile](Makefile) targets before reporting completion and report exact commands and outcomes:

- `make lint` — Go formatting, `golangci-lint`, `CGO_ENABLED=0` build, TypeScript typecheck, Knip, shell syntax, Compose config, `git diff --check`
- `make test` — `test-backend` (`go test -race` + leak checks, zero skipped tests), `test-frontend` (Vitest), `test-scripts` (Python + PostgreSQL)
- `make e2e` — Full-stack Playwright smoke tests against PostgreSQL
- `make sqlc` — Regenerate `backend/internal/db/sqlc/` after editing SQL queries
- `make check-all` — Run `lint`, `test`, and `e2e`

## 6. Workflow Triggers (Direct Edit vs OpenSpec vs ADR)

- **Direct edit**: Typo/wording fixes, adding tests, behavior-preserving refactors, or bug fixes that restore an already-specified contract.
- **OpenSpec Change**: Any user-visible behavior change, API/schema compatibility change, or change to auth, sync, navigation, or data semantics.
- **ADR (`docs/decisions/`)**: Long-term architectural boundaries, expensive or hard-to-reverse trade-offs, or superseding an existing ADR.

## 7. Public Language & Documentation Style

All public repository documentation, code and config comments, commit messages, PRs, and issues MUST be written in concise, objective, technical English. Do not include conversation transcripts, personal environment notes, or references to gitignored local directories.
