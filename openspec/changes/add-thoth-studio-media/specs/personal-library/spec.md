# Personal Library Specification Delta

## MODIFIED Requirements

### Requirement: Favorite example sentences with validated target_forms

Users SHALL list (`GET /api/sentences`), save (`POST /api/sentences`), and delete (`DELETE /api/sentences/{id}`) favorite sentences with `nl`, optional `en`/`zh` (<= 500 chars), `source_type` (`word_example`, `corpus`, `manual`, or `studio`), optional `source_title` (<= 200) and `source_url` (<= 500), and normalized `target_forms` (<= 8 items, <= 80 chars, default `[]`). Cross-user deletes MUST fail, and Demo writes MUST return `403`.

#### Scenario: Saving a favorite sentence normalizes target_forms

- **WHEN** a user submits `POST /api/sentences` with duplicate or whitespace-padded `target_forms`
- **THEN** the system trims, deduplicates in order, persists the sentence (including optional `zh`) for that user, and returns HTTP `201 Created`

#### Scenario: Saving a Studio sentence persists attribution metadata

- **WHEN** a non-demo user saves a sentence from Thoth Studio with `source_type = 'studio'`, `source_title`, and `source_url`
- **THEN** the system persists the sentence with its Studio attribution and returns it in `GET /api/sentences`

#### Scenario: Deleting another user's favorite sentence is rejected

- **WHEN** User B calls `DELETE /api/sentences/{id}` for a sentence owned by User A
- **THEN** the system returns HTTP `404 Not Found` and leaves User A's sentence intact

#### Scenario: Demo session cannot save or delete favorite sentences

- **WHEN** an authenticated Demo user calls `POST /api/sentences` or `DELETE /api/sentences/{id}`
- **THEN** the system rejects the request with HTTP `403 Forbidden` (`{"error":"Unavailable in demo mode"}`) and leaves seeded sentences unchanged
