# Study Progress Delta Specification

## MODIFIED Requirements

### Requirement: Home summary and historical statistics

`GET /api/home` SHALL return the user's active deck, today's bounded learn count (`daily_new_limit - today.learned_count`), total currently due review count (not capped by a daily review limit), today's check-in state, and `streak_days`. `GET /api/stats?days=N` (default 30) SHALL return daily check-in history, streak metrics, per-deck progress counts, and aggregate totals scoped exclusively to the authenticated user, without mistake or weak-word counts.

#### Scenario: Stats endpoint scopes all aggregates to the authenticated user

- **WHEN** User A calls `GET /api/stats?days=30`
- **THEN** returned check-ins, study seconds, and deck counts reflect only User A's records and omit retired mistake and weak-word totals
