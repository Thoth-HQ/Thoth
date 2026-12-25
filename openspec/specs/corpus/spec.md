# Corpus Specification

## Purpose

Defines Dutch parallel corpus full-text and trigram concordancer search, register filtering, per-word example retrieval, and Review example rotation.

## Requirements

### Requirement: Parallel corpus search with register filtering and rate limiting

`GET /api/corpus/search?q={query}&register={reg}&limit={n}&offset={m}` (rate-limited to 60 requests/minute per user) SHALL search `corpus_sentences` using PostgreSQL Dutch full-text (`nl_tsv` GIN) and trigram (`pg_trgm` GIN) indexes, supporting optional register filtering (e.g., spoken/written) and pagination. Unknown, duplicate, or invalid numeric query parameters MUST return HTTP `400 Bad Request`.

#### Scenario: Full-text corpus search returns Dutch-English sentence pairs

- **WHEN** an authenticated user calls `GET /api/corpus/search?q=huis&limit=10`
- **THEN** the system returns matching bilingual sentence pairs with highlighted target occurrences and pagination metadata

#### Scenario: Invalid or unknown query parameters rejected

- **WHEN** a client omits `q`, sends a non-positive `limit`, or includes an unknown query parameter on `GET /api/corpus/search`
- **THEN** the system returns HTTP `400 Bad Request`

### Requirement: Per-word corpus examples and Review context rotation

`GET /api/words/{id}/examples` (rate-limited to 60 requests/minute per user) SHALL return corpus example sentences matching the specified public word, supporting optional `register`, `limit`, and `offset` parameters (and rejecting `q` or unknown parameters). During Review, the client MAY surface alternative corpus examples for context rotation and allow saving sentences to the user's favorite examples.

#### Scenario: Fetching corpus examples for a word

- **WHEN** an authenticated user calls `GET /api/words/{id}/examples?limit=5` for a valid word ID
- **THEN** the system returns up to 5 matching bilingual corpus sentences for that word

#### Scenario: Invalid word ID rejected

- **WHEN** a client calls `GET /api/words/{id}/examples` with a non-positive or non-numeric ID
- **THEN** the system returns HTTP `400 Bad Request`
