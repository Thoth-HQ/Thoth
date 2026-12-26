# Vocabulary Content Specification

## Purpose

Defines canonical public Dutch vocabulary identity, bilingual grammar and coexistence representation, the built-in 100-word `Dutch Essentials` starter dataset, and idempotent offline content import boundaries.

## Requirements

### Requirement: Canonical public word identity and stable IDs

Each Dutch vocabulary entry in `words` SHALL be uniquely identified by a normalized `lemma`. Homographs with multiple parts of speech SHALL be merged into a single `words` record rather than duplicated. Public content imports and starter seeding MUST merge idempotently by `slug`/`lemma` and MUST NEVER drop, truncate, or renumber existing `words.id` values.

#### Scenario: Existing word IDs and user progress survive public sync

- **WHEN** starter seeding or `scripts/sync_public.sh` runs against a database containing existing words and `user_progress` rows
- **THEN** existing `words.id` primary keys remain unchanged and all user progress foreign keys remain valid

### Requirement: Dutch grammar and noun/verb coexistence representation

A word record SHALL store Dutch grammatical metadata (`article`, `plural`, `syllables`, `ipa`, `pos`, `poses[]`, `variants[]`, `is_reflexive`, `conjugations`, `senses[]` with `en` and optional `zh`, `examples[]` with `en`, optional `zh`, and `target_forms[]`, plus optional `collocations`, `derivatives`, `morphology`, and `synonyms` with optional Chinese fields). Clients MUST evaluate noun and verb fields independently so dual-POS words render both sections concurrently.

#### Scenario: Dual noun/verb word renders both grammar blocks

- **WHEN** a word has both noun metadata (`article`/`plural`) and verb metadata (`conjugations`)
- **THEN** the word detail view renders both the noun block and the verb conjugation block simultaneously rather than mutually exclusively

#### Scenario: Word detail renders Chinese translations when present

- **WHEN** `language` is `zh` and a word includes `zh` fields on its senses, examples, collocations, derivatives, morphology, and synonyms
- **THEN** the client displays the Simplified Chinese translations alongside the Dutch target text

### Requirement: Embedded 100-word Dutch Essentials starter deck

The backend binary SHALL embed the original 100-word `Dutch Essentials` starter dataset (`slug: dutch-essentials`, `series: starter`, `level: mixed`, `source_type: curated`) in 6 sections, with English and Simplified Chinese (`zh`) translations across senses, examples, collocations, derivatives, morphology, and synonyms, plus starter dictionary entries and curated corpus sentences.

#### Scenario: Automatic starter seed on empty public catalog

- **WHEN** the backend starts against a database with zero public decks
- **THEN** it acquires the `thoth.starter_seed` advisory lock and seeds `dutch-essentials` with its 100 words, dictionary entries, and corpus sentences in a single transaction

#### Scenario: Existing public catalog skips automatic seed

- **WHEN** the backend starts against a database that already contains at least one public deck
- **THEN** automatic starter seeding is skipped without modifying existing decks or words

#### Scenario: Explicit Admin CLI starter seed is additive and non-destructive

- **WHEN** an operator runs `thoth-server admin db seed-starter` on an instance with existing public decks
- **THEN** missing starter deck, words, dictionary entries, corpus sentences, and missing `zh` starter fields are added without changing existing `words.id`, English definitions, or user progress

### Requirement: Open-source content and copyright isolation

The public repository and built-in starter dataset SHALL contain only original or explicitly licensed open content under the repository's `AGPL-3.0` code license. Third-party copyrighted `.apkg` decks and audio files MUST NOT be committed to Git or bundled into public releases; operators MAY import legally held datasets privately via the offline `scripts/` ETL pipeline.

#### Scenario: Offline LLM enrichment enforces default cost cap

- **WHEN** an operator invokes `scripts/enrich_words.py` without an explicit limit override
- **THEN** the script caps processing to the default `--limit 20` unique lemmas and supports resumable staged output
