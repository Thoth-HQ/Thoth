# Deck Management Delta Specification

## MODIFIED Requirements

### Requirement: Per-deck study settings

Users SHALL be able to configure `daily_new_limit` (positive integer, default 20), `is_active`, and `hide_article_before_answer` (default `false`) per deck via `PATCH /api/decks/{id}/settings`. `daily_review_limit` SHALL no longer be enforced or configurable as a deck study limit.

#### Scenario: Invalid study limit rejected

- **WHEN** a user submits a non-positive `daily_new_limit` to `PATCH /api/decks/{id}/settings`
- **THEN** the system returns HTTP `400 Bad Request` without modifying settings
