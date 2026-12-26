# Spec Delta

## MODIFIED Requirements

### Requirement: Per-word personal notes

Users SHALL be able to read a single word's note (`GET /api/words/{id}/note`), create/update/clear a note (`PUT /api/words/{id}/note`), and list all of their notes (`GET /api/notes`). Every note operation MUST be strictly scoped to the authenticated user's `user_id`. Demo sessions MAY read seeded notes but MUST receive HTTP `403 Forbidden` on `PUT /api/words/{id}/note`, and the Demo UI MUST omit note editing controls.

#### Scenario: User saves and retrieves a word note

- **WHEN** User A saves a note via `PUT /api/words/{id}/note`
- **THEN** User A sees the updated note on `GET /api/words/{id}/note` and `GET /api/notes`, while User B cannot view or modify it

#### Scenario: Demo session cannot modify word notes

- **WHEN** an authenticated Demo user calls `PUT /api/words/{id}/note`
- **THEN** the system rejects the request with HTTP `403 Forbidden` (`{"error":"Unavailable in demo mode"}`) and leaves seeded notes unchanged

### Requirement: Favorite example sentences with validated target_forms

Users SHALL support listing (`GET /api/sentences`), saving (`POST /api/sentences`), and deleting (`DELETE /api/sentences/{id}`) their favorite sentences. `target_forms` MUST be trimmed, deduplicated, capped at 8 items (<= 80 chars, no control chars), defaulting to `[]`. Deleting another user's sentence MUST fail. Demo sessions MAY read seeded items but MUST receive `403` on writes.

#### Scenario: Saving a favorite sentence normalizes target_forms

- **WHEN** a user submits `POST /api/sentences` with duplicate or whitespace-padded `target_forms`
- **THEN** the system trims, deduplicates in order, persists the sentence for that user, and returns HTTP `201 Created`

#### Scenario: Deleting another user's favorite sentence is rejected

- **WHEN** User B calls `DELETE /api/sentences/{id}` for a sentence owned by User A
- **THEN** the system returns HTTP `404 Not Found` and leaves User A's sentence intact

#### Scenario: Demo session cannot save or delete favorite sentences

- **WHEN** an authenticated Demo user calls `POST /api/sentences` or `DELETE /api/sentences/{id}`
- **THEN** the system rejects the request with HTTP `403 Forbidden` (`{"error":"Unavailable in demo mode"}`) and leaves seeded sentences unchanged
