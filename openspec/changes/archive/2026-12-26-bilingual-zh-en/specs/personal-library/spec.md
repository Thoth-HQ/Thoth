# Spec Delta

## MODIFIED Requirements

### Requirement: Favorite example sentences with validated target_forms

Users SHALL support listing (`GET /api/sentences`), saving (`POST /api/sentences`), and deleting (`DELETE /api/sentences/{id}`) favorite sentences with `nl`, optional `en` and `zh` (each <= 500 chars), and `target_forms` (trimmed, deduplicated, <= 8 items, <= 80 chars, no control chars, default `[]`). Deleting another user's sentence MUST fail. Demo sessions MAY read seeded items but MUST receive `403` on writes.

#### Scenario: Saving a favorite sentence normalizes target_forms

- **WHEN** a user submits `POST /api/sentences` with duplicate or whitespace-padded `target_forms`
- **THEN** the system trims, deduplicates in order, persists the sentence (including optional `zh`) for that user, and returns HTTP `201 Created`

#### Scenario: Deleting another user's favorite sentence is rejected

- **WHEN** User B calls `DELETE /api/sentences/{id}` for a sentence owned by User A
- **THEN** the system returns HTTP `404 Not Found` and leaves User A's sentence intact

#### Scenario: Demo session cannot save or delete favorite sentences

- **WHEN** an authenticated Demo user calls `POST /api/sentences` or `DELETE /api/sentences/{id}`
- **THEN** the system rejects the request with HTTP `403 Forbidden` (`{"error":"Unavailable in demo mode"}`) and leaves seeded sentences unchanged
