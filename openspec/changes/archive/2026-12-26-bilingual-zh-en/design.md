# Design

## Context

See [proposal.md](./proposal.md) for motivation and scope. Thoth currently stores word meanings, examples, collocations, derivatives, morphology, and synonyms as JSONB columns in `words` with English-only keys (`en`, `meaning`, `summary`, `nuance`), syncs 4 display preferences in `user_preferences`, and renders hardcoded English UI copy across React views per [ADR 0008](../../../docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md).

## Goals / Non-Goals

**Goals:**
- Provide a single cross-device `language` preference (`"en"` | `"zh"`, default `"en"`) that switches both UI chrome and core vocabulary translations atomically.
- Keep all vocabulary JSONB and API additions strictly backward-compatible so existing self-hosted decks, packs, and clients continue functioning without breakage.
- Guarantee graceful English fallback whenever any `zh` field is absent or empty (e.g., third-party decks, Kaikki dictionary entries, corpus sentences).
- Preserve all iOS PWA and minimalist UI guardrails (`100dvh`, single `<audio>`, single-row preferences, zero filler subtitles, zero `xxx · xxx` metadata, zero internal jargon).

**Non-Goals:**
- Adding an external i18n runtime library (`i18next`, `react-intl`) or lazy locale JSON fetching.
- Bulk-translating `dict_entries` or `corpus_sentences`.
- Auto-detecting browser locale on first login (default is always `"en"` until the user selects `"中文"`).

## Decisions

### 1. Schema Extension (`014_bilingual_zh_en.sql`)

Append idempotent migration `014_bilingual_zh_en.sql`:
```sql
ALTER TABLE user_preferences
    ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en';

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'user_preferences'::regclass AND conname = 'user_preferences_language_check') THEN
        ALTER TABLE user_preferences ADD CONSTRAINT user_preferences_language_check CHECK (language IN ('en', 'zh'));
    END IF;
END $$;

ALTER TABLE user_favorite_examples
    ADD COLUMN IF NOT EXISTS zh TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'user_favorite_examples'::regclass AND conname = 'user_favorite_examples_zh_check') THEN
        ALTER TABLE user_favorite_examples ADD CONSTRAINT user_favorite_examples_zh_check CHECK (char_length(zh) <= 500);
    END IF;
END $$;
```
Table count stays 17 business tables + `schema_migrations`, with 20 validated foreign keys. `DemoStore.ResetDemo` seeds `language = 'en'` explicitly in `user_preferences`.

### 2. Backward-Compatible Vocabulary JSONB & API Projections

Extend optional Simplified Chinese keys inside `words` JSONB columns without altering existing English keys:
- `senses[]`: `{pos, nl, en, zh?, article, is_reflexive}`
- `examples[]`: `{id, nl, en, zh?, target_forms, audio_url}`
- `collocations[]`: `{phrase, en, zh?}`
- `derivatives[]`: `{word, pos, en, zh?}`
- `morphology`: `{parts: [{piece, type, meaning, meaning_zh?}], summary, summary_zh?}`
- `synonyms[]`: `{word, pos, en, zh?, nuance, nuance_zh?}`

Backend flat projections add optional `zh` (`json:"zh,omitempty"` or `""`) extracted from `COALESCE(w.senses->0->>'zh', '')`:
- Learn choices (`Choice.ZH`), Article/Spelling/Verb/Cloze practice items (`ZH`), Word Notes (`WordNoteItem.ZH`), Dictionary Search (`SearchMatch.ZH`), Capture Match (`CaptureWord.ZH`), Export (`ExportWord.ZH`, `ExportWord.ExampleZH`), and Saved Sentences (`FavoriteExample.ZH`, optional `zh` on `POST /api/sentences`).
- Static deck packs (`scripts/build_packs.py`) pass `words` JSONB columns through verbatim (`schema_version: 1` remains backward-compatible).

### 3. Starter Deck Chinese Translations & Non-Destructive Backfill

- Populate Simplified Chinese translations for all 100 words in `backend/internal/db/starter/dutch_essentials.json` and validate completeness in `backend/internal/db/starter/starter_test.go`.
- In `persistence/admin/starter.go` (`SeedStarter`), keep existing `ON CONFLICT (lemma) DO NOTHING` for word insertion (preserving `words.id`), and when running explicit `thoth-server admin db seed-starter`, merge missing `zh` keys into existing `dutch-essentials` words only where the existing row lacks `zh` (never overwriting user progress or renumbering `words.id`), bumping `dutch-essentials` `content_version` when any word JSONB is enriched so static packs detect the update.

### 4. Offline ETL Support (`scripts/enrich_words.py`)

- Add optional `zh` / `meaning_zh` / `summary_zh` / `nuance_zh` fields to the Pydantic models in `scripts/enrich_words.py` and update the enrichment prompt to produce concise Simplified Chinese alongside English.
- Add a resumable `--backfill-zh` mode (or dedicated `scripts/translate_zh.py` sharing DB connection helpers) that reads existing `words` rows missing `senses->0->>'zh'`, translates core JSONB fields in batches, enforces the mandatory default `--limit 20` cost cap, and updates only the JSONB columns in place without changing `words.id`.

### 5. Lightweight Type-Safe Frontend i18n (`frontend/src/i18n/`)

- Create `frontend/src/i18n/messages.ts` containing `type Language = 'en' | 'zh'`, strongly typed message catalogs (`en` and `zh`), `useT()` hook reading `usePreferences().language`, and `pickText(lang, en, zh)` helper (`lang === 'zh' && zh?.trim() ? zh : en`).
- Sync `<html lang={language === 'zh' ? 'zh-CN' : 'en'}>` in `App.tsx`.
- For unauthenticated views (`LoginPage`), read/write a lightweight `thoth.lang.v1` fallback in `localStorage` (default `'en'`) and hydrate from `user_preferences.language` on sign-in.
- In `MePage` → `Preferences`, add a single-row `Language` (`语言`) segmented toggle (`English` | `中文`) matching the existing `Review batch` pill style.
- Keep Dutch strings untouched (`de`/`het` pills, `lemma`, `syllables`, `variants`, `conjugations`, `zich`, Dutch example sentences, `nl-NL` speech synthesis).

### 6. Governance & Documentation Updates

- Update `AGENTS.md` §4 and [ADR 0008](../../../docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md) to reflect concise English and Simplified Chinese (`en`/`zh`) UI support while retaining all minimalism rules.
- Update `docs/Architecture.md`, `deploy/DEPLOY.md`, and `docs/testing.md`.

## Risks / Trade-offs

- **Third-party decks without `zh`** → Automatic fallback to `en` guarantees zero blank glosses or broken Learn distractor pools.
- **Large diff across frontend components** → Centralizing all strings in `frontend/src/i18n/messages.ts` with TypeScript key checking ensures missing translations fail `tsc --noEmit` at compile time, and keeping `en` as default keeps existing English Vitest and E2E selectors passing while adding dedicated `zh` coverage.
- **Demo mode language switching** → `PATCH /api/preferences` is already allowed in Demo mode (bounded enum `'en' | 'zh'`, no free text), so visitors on `demo.thothlang.app` can test both English and Chinese seamlessly; hourly resets restore `language = 'en'`.
