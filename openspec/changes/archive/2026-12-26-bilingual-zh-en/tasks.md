# Tasks

## 1. Schema, Queries, and Preferences

- [x] 1.1 Add append-only migration `backend/internal/db/migrations/014_bilingual_zh_en.sql` adding `user_preferences.language` (`DEFAULT 'en'`, `CHECK (language IN ('en', 'zh'))`) and `user_favorite_examples.zh` (`DEFAULT ''`, `CHECK (char_length(zh) <= 500)`); add idempotency and constraint tests in `backend/internal/infra/database/postgres_test.go` (keeping 17 business tables and 20 validated FKs).
- [x] 1.2 Update `backend/internal/db/queries/*.sql` and regenerate via `make sqlc` to read/write `user_preferences.language`, `user_favorite_examples.zh`, and optional `zh` projections (`COALESCE(w.senses->0->>'zh', '')`) across study, dictionary search, capture match, notes, and export queries.
- [x] 1.3 Update `domain/study`, `application/study`, `infra/persistence/{study,account,dictionary,capture}`, and `interfaces/http/{study,dictionary,capture}` to validate and expose `language` (`en`|`zh`) and optional `zh` fields (including `DemoStore.ResetDemo` seeding `language = 'en'` and `zh` on seeded sentences); verify with `go test -race ./internal/...`.

## 2. Embedded Starter Deck & Offline ETL

- [x] 2.1 Add complete, natural Simplified Chinese (`zh`, `meaning_zh`, `summary_zh`, `nuance_zh`) translations for all 100 words in `backend/internal/db/starter/dutch_essentials.json` and enforce completeness in `backend/internal/db/starter/starter_test.go`.
- [x] 2.2 Update `backend/internal/infra/persistence/admin/starter.go` so `thoth-server admin db seed-starter` non-destructively backfills missing `zh` fields on existing `dutch-essentials` words without changing `words.id` or overwriting English text, bumping `content_version` when modified; add integration tests in `backend/internal/infra/persistence/admin/starter_test.go`.
- [x] 2.3 Extend `scripts/enrich_words.py` Pydantic models and LLM prompt to output both `en` and `zh` fields, and add a resumable `--backfill-zh` mode (retaining the default `--limit 20` cost cap) with Python unit tests in `scripts/`.

## 3. Frontend Lightweight i18n & Bilingual Vocabulary Rendering

- [x] 3.1 Add `frontend/src/i18n/messages.ts` (`en` and `zh` catalogs, `useT()`, `pickText(lang, en, zh)`), extend `frontend/src/types/api.ts`, `frontend/src/api/client.ts`, and `frontend/src/session/preferences.ts` with `language` (`en`|`zh`, default `en`), and sync `<html lang>` in `frontend/src/App.tsx`.
- [x] 3.2 Add the single-row `Language` (`English` | `中文`) selector to `MePage.tsx` Preferences and localize all navigation tabs, pages, sheets, drills, and error messages (`Login`, `Home`, `Learn`, `Review`, `Practice` + 6 drills, `Library` + subviews, `Me`, `LookupSheet`, `ExportSheet`, `CaptureSheet`, `AddToDeckSheet`, `ErrorBoundary`).
- [x] 3.3 Update all vocabulary rendering paths (`WordDetail`, `LearnPage`, `ReviewPage`, `LookupSheet`, `LibraryPage`, `CaptureSheet`, `ExportSheet`, `ArticleSprintPage`, `SpellingPage`, `VerbPracticePage`, `ClozePage`, `AudioWalkPage`, `localStudy.ts`) to resolve `pickText(language, en, zh)` with automatic English fallback when `zh` is absent; add Vitest tests covering `en`/`zh` switching and fallback.

## 4. Governance, Docs, E2E, and Verification

- [x] 4.1 Update `AGENTS.md` §4, `docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md`, `docs/Architecture.md`, `deploy/DEPLOY.md`, and `docs/testing.md` to document `en`/`zh` UI and vocabulary support and migration `014`.
- [x] 4.2 Add Playwright E2E coverage in `frontend/e2e/smoke.spec.ts` verifying switching `Language` to `中文` in Preferences persists across reload, updates navigation/UI copy and `Dutch Essentials` word translations, and switches cleanly back to `English`.
- [x] 4.3 Run `make sqlc`, `make lint`, `make test` (zero skipped Go tests), `make e2e`, isolated `deploy/restore_drill.sh` (`001`–`014`), `openspec validate --all --strict --no-interactive`, and `git diff --check`.

## Workflow follow-up

- Sync delta specs and archive `bilingual-zh-en` after implementation and review pass.
- Commit, push, and open/link the pull request targeting `master`.
