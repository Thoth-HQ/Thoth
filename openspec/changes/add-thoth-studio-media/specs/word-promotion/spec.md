# Word Promotion Specification

## Purpose

Defines idempotent on-demand promotion of full-dictionary Dutch lemmas (`dict_entries`) into canonical study cards (`words` with `source='promoted'`), private-deck enrollment, and optional Studio context-sentence saving.

## ADDED Requirements

### Requirement: On-demand promotion of dictionary lemmas into study words

`POST /api/words/promote` SHALL accept `{lemma, deck_id?, context_sentence?}` with an optional `Idempotency-Key`. Existing `words` lemmas MUST be reused without overwriting curated fields. Otherwise, the backend MUST resolve `lemma` via `dict_entries`/`dict_forms`, insert `words` with `source = 'promoted'` and English senses, and return `404 Not Found` for unknown lemmas.

#### Scenario: Promoting a dictionary-only lemma creates a promoted word

- **WHEN** a non-demo user submits a `dict_entries` lemma not yet in `words` to `POST /api/words/promote`
- **THEN** the backend inserts a new `words` row with `source = 'promoted'`, enrolls it in the target private deck, and returns HTTP `201 Created` with `{word, created: true, added_to_deck: true}`

#### Scenario: Promoting an already curated word reuses its existing ID

- **WHEN** a non-demo user submits a lemma that already exists in `words` to `POST /api/words/promote`
- **THEN** the backend preserves the existing `words.id` and curated fields, adds it idempotently to the target private deck, and returns HTTP `200 OK` with `created: false`

#### Scenario: Unknown lemma is rejected

- **WHEN** a user submits a lemma that does not exist in `words`, `dict_entries`, or `dict_forms`
- **THEN** the backend returns HTTP `404 Not Found` and creates no word or deck entry

### Requirement: Private deck ownership enforcement and default Studio deck

`POST /api/words/promote` MUST verify inside the transaction that any supplied `deck_id` is a private deck owned by the authenticated caller; public decks or another user's private deck MUST be rejected with HTTP `403 Forbidden` or `404 Not Found`. When `deck_id` is omitted, the backend MUST idempotently get or create the caller's private `"Studio"` deck and add the promoted word to it.

#### Scenario: Promoting without deck_id auto-creates the caller's private Studio deck

- **WHEN** a non-demo user calls `POST /api/words/promote` without `deck_id` and has no private `"Studio"` deck yet
- **THEN** the backend creates a private deck named `"Studio"` owned by the caller, adds the word to `deck_words`, and returns the deck ID

#### Scenario: Promoting into a public deck or another user's deck is rejected

- **WHEN** User A calls `POST /api/words/promote` with a public `deck_id` or a private `deck_id` owned by User B
- **THEN** the backend rejects the request with HTTP `403 Forbidden` or `404 Not Found` without modifying `deck_words`

### Requirement: Optional Studio context-sentence saving during promotion

When `context_sentence` (`{nl, en?, source_title?, source_url?}`) is supplied to `POST /api/words/promote`, the backend SHALL validate sentence length (`nl` 1–500 chars, optional `en` <= 500 chars) and idempotently save it into `user_favorite_examples` with `word_id` linked to the promoted word and `source_type = 'studio'`. Duplicate `(user_id, nl)` entries MUST NOT fail the promotion.

#### Scenario: Promotion with context sentence links sentence to promoted word

- **WHEN** a non-demo user promotes `maatregel` with a NOS News context sentence
- **THEN** the transaction inserts or reuses `user_favorite_examples` with `source_type = 'studio'`, `word_id` set to `maatregel`'s ID, and `source_title`/`source_url` persisted
