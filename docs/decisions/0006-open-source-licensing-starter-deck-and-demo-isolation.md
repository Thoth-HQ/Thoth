# 0006: Open-Source Licensing, Starter Deck, and Demo Isolation

- **Status**: `Reconstructed` (licensing/content boundary and standalone Demo confirmed 2026-12-25; Demo isolation scheduled for Phase 5)
- **Date**: 2026-12-25

## Context

Thoth is distributed as an open-source self-hosted application that needs an immediately usable out-of-the-box vocabulary experience and a low-friction public demo, without redistributing third-party copyrighted Anki decks or exposing real user accounts to shared-demo resets.

- **Original historical motivation for adopting AGPL-3.0 and switching from third-party decks to an original 100-word Starter deck**: `Unknown / Pending Confirmation`.

## Decision

1. **License & content boundary**:
   - Source code is licensed under **AGPL-3.0** ([LICENSE](../../LICENSE)).
   - The public repository and official Demo ship only the original embedded 100-word `Dutch Essentials` starter deck (`backend/internal/db/starter/dutch_essentials.json`) plus optional ETL import scripts (`scripts/`). Third-party copyrighted Anki decks and audio are never distributed with the project; self-hosters import their own licensed material.
2. **As-Is Demo sandbox (`b6db191`)**:
   - Passwordless `Try Demo` login backed by a configurable `DEMO_USER_EMAIL` account, guarded against paid/expensive operations (uploads, Vision, uncached TTS) and reset on idle timeout or visitor reset.
3. **Confirmed Phase 5 Demo isolation (not yet implemented in `b6db191`)**:
   - Run the official Demo on a **standalone instance and database** (`demo.thothlang.app`) with a persistent database demo-identity flag (removing email-collision account takeover).
   - Disable Demo creation and entrypoints by default on standard self-hosted installs; remove `Try Demo` from the production main site after beta while keeping `demo.thothlang.app` live.
   - Replace idle-timeout and visitor manual reset buttons with **hourly on-the-hour scheduled resets** that invalidate all active demo sessions (returning clients to Home), plus an emergency `thoth-server admin demo reset` CLI restricted to Demo-mode instances.

## Alternatives Considered

- **Historical license/starter alternatives**: `Unknown / Pending Confirmation`.
- **Sharing a database between public Demo and real users** — Rejected in 2026-12 review due to email-collision risk and blast radius during resets.
- **Shipping an empty app with no starter deck** — Rejected; self-hosters need an immediate first-run study experience.
- **Keeping visitor-triggered `Reset demo` button** — Rejected in 2026-12 review because concurrent visitors wipe each other's active sessions.

## Consequences

- **Good**: Clear copyright hygiene, immediate first-run usability, zero risk of Demo resets affecting real users once Phase 5 lands, and bounded Demo API costs.
- **Bad**: Official Demo requires maintaining a separate deployment instance; self-hosters wanting larger decks must run the offline import pipeline themselves.
- **Neutral**: Every release must verify that Git, container images, `/audio/*`, and `/packs/*` contain only authorized content.

## References

- [LICENSE](../../LICENSE)
- [backend/internal/db/starter/embed.go](../../backend/internal/db/starter/embed.go)
- [backend/internal/infra/persistence/account/demo.go](../../backend/internal/infra/persistence/account/demo.go)
- Commits `32c925d`, `60b86fe`, `813cea3`, `575384f`
