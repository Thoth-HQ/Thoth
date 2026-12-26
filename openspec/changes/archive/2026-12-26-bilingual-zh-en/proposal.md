# Proposal

## Why

Chinese-speaking Dutch learners using Thoth currently only have English UI copy and English glosses/examples across the built-in starter deck and offline enrichment pipeline. Adding a single cross-device `Language` preference (`English` / `中文`) that switches both UI chrome and core vocabulary translations—with automatic English fallback whenever Chinese translations are absent—makes Thoth immediately accessible to both English and Simplified Chinese learners while preserving its minimalist design.

## What Changes

- Add append-only migration `014_bilingual_zh_en.sql` adding `user_preferences.language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'zh'))` and `user_favorite_examples.zh TEXT NOT NULL DEFAULT '' CHECK (char_length(zh) <= 500)` (keeping 17 business tables + `schema_migrations` and 20 validated foreign keys).
- Extend `GET /api/preferences`, `PATCH /api/preferences`, `/api/home`, and `/api/stats` to persist and return `language` (`"en"` | `"zh"`, default `"en"`).
- Extend vocabulary JSONB structures (`senses[].zh`, `examples[].zh`, `collocations[].zh`, `derivatives[].zh`, `morphology.parts[].meaning_zh`, `morphology.summary_zh`, `synonyms[].zh`, `synonyms[].nuance_zh`) and flat word projections (`Learn` choices, Article/Spelling/Verb/Cloze drills, Notes list, Dictionary search, Capture match, Saved sentences, Export) with optional `zh` fields. Missing `zh` values automatically fall back to `en` on the client.
- Add Simplified Chinese (`zh`) translations for all 100 words in `backend/internal/db/starter/dutch_essentials.json` and update `thoth-server admin db seed-starter` so existing installations can non-destructively backfill missing `zh` fields on `Dutch Essentials` words without changing `words.id`.
- Extend `scripts/enrich_words.py` (retaining the default `--limit 20` safeguard) to generate both `en` and `zh` translations for newly enriched words, and add a resumable `--backfill-zh` mode/script (also capped at default `--limit 20`) for existing self-hosted words.
- Introduce a lightweight, zero-dependency TypeScript i18n layer (`frontend/src/i18n/`) controlled by `usePreferences().language` with a single-row `Language` selector (`English` | `中文`) in Preferences, translating all UI screens, navigation, buttons, and error messages while preserving minimalist UI guardrails (`100dvh`, single `<audio>`, zero filler subtitles, no `xxx · xxx` metadata, no internal terminology).
- Amend `AGENTS.md` §4 and [ADR 0008](../../../docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md) to reflect concise English and Simplified Chinese (`en`/`zh`) UI support.

### Non-Goals

- Translating the 138k+ Kaikki `dict_entries` or `corpus_sentences` tables (these remain English with graceful fallback when `language = "zh"`).
- Separate UI language vs. definition language selectors or simultaneous EN+ZH dual-line gloss display.
- Changing Dutch target vocabulary, `de`/`het` articles, grammar forms, example sentences, or FSRS scheduling semantics.
- Translating public repository documentation, code comments, or OpenSpec artifacts out of English.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `study-experience`: Add `language` (`en` | `zh`, default `en`) to cross-device synced user preferences; expand UI guardrails and navigation labels from English-only to concise English and Simplified Chinese (`en`/`zh`).
- `vocabulary-content`: Support optional Simplified Chinese (`zh`) fields across word senses, examples, collocations, derivatives, morphology, and synonyms; include complete `zh` translations in the embedded 100-word `Dutch Essentials` starter deck and additive starter backfill; extend offline LLM enrichment with `zh` generation under the default `--limit 20` cap.
- `personal-library`: Support optional `zh` text on saved favorite example sentences (`POST /api/sentences`, `GET /api/sentences`, `GET /api/export`) with graceful English fallback.

## Impact

- **Database**: Migration `014_bilingual_zh_en.sql` alters `user_preferences` and `user_favorite_examples` (still 17 business tables + `schema_migrations`, 20 validated FKs).
- **Backend**: `db/starter/dutch_essentials.json`, `db/queries/*`, `sqlc`, `domain/study`, `application/study`, `infra/persistence/{study,admin,dictionary,capture}`, `interfaces/http/{study,dictionary,capture}`.
- **Frontend**: `frontend/src/i18n/`, `session/preferences.ts`, `types/api.ts`, `api/client.ts`, all pages and components, Vitest and Playwright E2E suites.
- **Offline ETL & Docs**: `scripts/enrich_words.py`, `scripts/translate_zh.py` (or `--backfill-zh`), `AGENTS.md`, `docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md`, `docs/Architecture.md`, `docs/testing.md`, `deploy/DEPLOY.md`.
