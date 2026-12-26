# Deck Management Delta Specification

## MODIFIED Requirements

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
