# Personal Library Specification

## Purpose

Defines user-owned study assets: filtered word lists (favorites, mastered, learned), per-word notes, favorite example sentences with `target_forms`, and rate-limited personal data export.

## Requirements

### Requirement: Paginated personal word list filtering

`GET /api/words?filter=favorites|mastered|learned&deck_id=&page=&limit=` SHALL return a paginated list of words matching the requested filter for the authenticated user, optionally narrowed to a specific accessible `deck_id`. Missing or duplicate `filter` parameters or invalid pagination values MUST return HTTP `400 Bad Request`.

#### Scenario: Filtering user favorites

- **WHEN** an authenticated user calls `GET /api/words?filter=favorites&page=1&limit=20`
- **THEN** the system returns only words where `is_favorite = true` for that user, along with total count and pagination metadata

### Requirement: Per-word personal notes

Users SHALL be able to read a single word's note (`GET /api/words/{id}/note`), create/update/clear a note (`PUT /api/words/{id}/note`), and list all of their notes (`GET /api/notes`). Every note operation MUST be strictly scoped to the authenticated user's `user_id`.

#### Scenario: User saves and retrieves a word note

- **WHEN** User A saves a note via `PUT /api/words/{id}/note`
- **THEN** User A sees the updated note on `GET /api/words/{id}/note` and `GET /api/notes`, while User B cannot view or modify it

### Requirement: Favorite example sentences with validated target_forms

Users SHALL be able to list (`GET /api/sentences`), save (`POST /api/sentences`), and delete (`DELETE /api/sentences/{id}`) their own favorite example sentences. `POST /api/sentences` MAY include `target_forms: string[]`, which MUST be trimmed, deduplicated in order, capped at 8 items (each ≤ 80 characters, no control characters), and defaulted to `[]`. Deleting another user's sentence MUST be rejected.

#### Scenario: Saving a favorite sentence normalizes target_forms

- **WHEN** a user submits `POST /api/sentences` with duplicate or whitespace-padded `target_forms`
- **THEN** the system trims, deduplicates in order, persists the sentence for that user, and returns HTTP `201 Created`

#### Scenario: Deleting another user's favorite sentence is rejected

- **WHEN** User B calls `DELETE /api/sentences/{id}` for a sentence owned by User A
- **THEN** the system returns HTTP `404 Not Found` and leaves User A's sentence intact

### Requirement: Rate-limited personal study data export

`GET /api/export?scope=...` (rate-limited to 10 requests/minute per user) SHALL export the authenticated user's words/progress, notes, and favorite sentences in a structured snapshot (which the frontend formats as Markdown, CSV, or Anki-TSV). Exports MUST be capped at 10,000 rows per collection and set `truncated: true` when the cap is reached. Unknown or duplicate query parameters MUST return HTTP `400 Bad Request`.

#### Scenario: Export isolates data to the authenticated user and flags truncation

- **WHEN** an authenticated user calls `GET /api/export`
- **THEN** the response includes only that user's records, caps collections at 10,000 rows, and sets `truncated: true` if any collection exceeds the cap

#### Scenario: Export rate limit exceeded

- **WHEN** a user calls `GET /api/export` more than 10 times within one minute
- **THEN** the system returns HTTP `429 Too Many Requests` with a `Retry-After` header
