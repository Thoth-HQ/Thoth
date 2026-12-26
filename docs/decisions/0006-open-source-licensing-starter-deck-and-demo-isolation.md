# 0006: Open-Source Licensing, Starter Deck, and Demo Isolation

- **Status**: Implemented (standalone Demo isolation completed 2026-12-26)
- **Date**: 2026-12-25

## Context

Thoth is distributed as an open-source self-hosted application that needs an immediately usable out-of-the-box vocabulary experience and a low-friction public demo, without redistributing third-party copyrighted Anki decks or exposing real user accounts to shared-demo resets.

- **Original historical motivation for adopting AGPL-3.0 and switching from third-party decks to an original 100-word Starter deck**: `Unknown / Pending Confirmation`.

## Decision

1. **License & content boundary**:
   - Source code is licensed under **AGPL-3.0** ([LICENSE](../../LICENSE)).
   - The public repository and official Demo ship only the original embedded 100-word `Dutch Essentials` starter deck (`backend/internal/db/starter/dutch_essentials.json`) plus optional ETL import scripts (`scripts/`). Third-party copyrighted Anki decks and audio are never distributed with the project; self-hosters import their own licensed material.
2. **Standalone Demo isolation**:
   - Use a dedicated deployment and database for `demo.thothlang.app`. Standard installations default to `DEMO_MODE=false`. Standalone mode requires one persistent Demo identity, rejects ordinary users and allows only passwordless entry.
   - Block private decks, persistent free-text writes, uploads, cloud Vision and uncached speech synthesis. Keep public decks, local captures and study available.
   - Reset progress at the start of every hour or through the operator-only `thoth-server admin demo reset`. Store the session version in PostgreSQL so independent processes invalidate active tokens immediately. Clients clear local state and re-enter Home on their next request.

## Alternatives Considered

- **Historical license/starter alternatives**: `Unknown / Pending Confirmation`.
- **Sharing a database between public Demo and real users** — Rejected in 2026-12 review due to email-collision risk and blast radius during resets.
- **Shipping an empty app with no starter deck** — Rejected; self-hosters need an immediate first-run study experience.

## Consequences

- **Good**: Clear copyright hygiene, immediate first-run usability, isolated Demo resets, and bounded Demo API costs.
- **Bad**: Official Demo requires maintaining a separate deployment instance; self-hosters wanting larger decks must run the offline import pipeline themselves.
- **Neutral**: Every release must verify that Git, container images, `/audio/*`, and `/packs/*` contain only authorized content.

## References

- [LICENSE](../../LICENSE)
- [backend/internal/db/starter/embed.go](../../backend/internal/db/starter/embed.go)
- [backend/internal/infra/persistence/account/demo.go](../../backend/internal/infra/persistence/account/demo.go)
- Commits `32c925d`, `60b86fe`, `813cea3`, `575384f`
