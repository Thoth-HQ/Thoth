# Spec Delta

## MODIFIED Requirements

### Requirement: Custom private deck lifecycle

Authenticated users SHALL be able to create private decks via `POST /api/decks` and delete only their own private decks via `DELETE /api/decks/{id}`. Deleting a deck MUST NOT delete shared public `words` rows or the user's cross-deck `user_progress`. Demo sessions MUST receive HTTP `403 Forbidden` on `POST /api/decks` and `DELETE /api/decks/{id}`, and the Demo UI MUST omit deck creation and deletion controls.

#### Scenario: Creating a private deck

- **WHEN** an authenticated user submits a valid name, optional description, and level to `POST /api/decks`
- **THEN** the system creates a private deck owned by that user with `content_version = 1` and returns HTTP `201 Created`

#### Scenario: Deleting another user's or a public deck is rejected

- **WHEN** a user calls `DELETE /api/decks/{id}` for a public deck or a private deck owned by another user
- **THEN** the system rejects the mutation with HTTP `403 Forbidden` or `404 Not Found` and leaves the deck intact

#### Scenario: Demo session cannot create or delete private decks

- **WHEN** an authenticated Demo user calls `POST /api/decks` or `DELETE /api/decks/{id}`
- **THEN** the system rejects the request with HTTP `403 Forbidden` (`{"error":"Unavailable in demo mode"}`) without modifying decks

### Requirement: Private deck word membership and content versioning

Deck owners SHALL be able to add words (`POST /api/decks/{id}/words`) and remove words (`DELETE /api/decks/{id}/words/{word_id}`) on their own private decks. Every membership change MUST increment the deck's `content_version` so downstream deck-pack caches detect updates. Demo sessions MUST receive HTTP `403 Forbidden` on both endpoints while retaining public deck selection and shelf settings.

#### Scenario: Adding a word increments content version

- **WHEN** a deck owner adds an existing public word to their private deck via `POST /api/decks/{id}/words`
- **THEN** the word is associated in `deck_words` (idempotently on duplicates) and the deck's `content_version` increments

#### Scenario: Non-owner cannot mutate deck membership

- **WHEN** a user attempts to add or remove words on a public deck or another user's private deck
- **THEN** the system rejects the request and does not modify `deck_words`

#### Scenario: Demo session cannot mutate deck membership

- **WHEN** an authenticated Demo user calls `POST /api/decks/{id}/words` or `DELETE /api/decks/{id}/words/{word_id}`
- **THEN** the system rejects the request with HTTP `403 Forbidden` (`{"error":"Unavailable in demo mode"}`) and leaves `deck_words` unchanged
