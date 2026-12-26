# Deck Management Specification

## Purpose

Defines public and user-owned private vocabulary decks, deck shelf management, word membership mutations, active-deck selection, and per-deck study settings.

## Requirements

### Requirement: Public and private deck visibility and ownership

The system SHALL distinguish public decks (`is_public = true`, `owner_user_id IS NULL`) from private user-owned decks (`is_public = false`, `owner_user_id = user_id`). Listing decks (`GET /api/decks`) SHALL return all public decks plus only the authenticated user's own private decks, along with per-user settings and progress counts.

#### Scenario: User lists accessible decks

- **WHEN** an authenticated user calls `GET /api/decks`
- **THEN** the system returns all public decks and only private decks owned by that user, never exposing another user's private decks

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

### Requirement: Single active deck selection and default fallback

Each user SHALL have at most one active deck (`idx_user_deck_single_active`), falling back to `dutch-essentials` → `dutch-general` → lowest public deck ID → eligible owned deck. Changing the effective active deck ID (switching, shelf removal, or deleting it) MUST increment `users.learn_session_version`; editing settings on the current active deck MUST NOT.

#### Scenario: Switching active deck atomically deactivates the previous deck

- **WHEN** a user calls `PATCH /api/decks/{id}/settings` with `is_active: true` for an accessible deck
- **THEN** the system transactionally sets that deck active and deactivates any previously active deck for that user

#### Scenario: Removing a deck from shelf preserves word progress

- **WHEN** a user calls `DELETE /api/decks/{id}/shelf`
- **THEN** the deck's `user_deck_settings` row is removed (promoting a fallback active deck if needed) while preserving all `user_progress` records

#### Scenario: Switching active deck increments learn_session_version

- **WHEN** a user switches from Deck A to Deck B (even if they later switch back to Deck A)
- **THEN** `users.learn_session_version` increments on each active-deck change so prior Learn sessions cannot be resurrected

### Requirement: Per-deck study settings

Users SHALL be able to configure `daily_new_limit` (positive integer, default 20), `is_active`, and `hide_article_before_answer` (default `false`) per deck via `PATCH /api/decks/{id}/settings`. `daily_review_limit` SHALL no longer be enforced or configurable as a deck study limit.

#### Scenario: Invalid study limit rejected

- **WHEN** a user submits a non-positive `daily_new_limit` to `PATCH /api/decks/{id}/settings`
- **THEN** the system returns HTTP `400 Bad Request` without modifying settings
