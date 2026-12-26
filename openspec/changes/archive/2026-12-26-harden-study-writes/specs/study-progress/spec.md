# Study Progress Delta Specification

## MODIFIED Requirements

### Requirement: Automatic daily check-ins and streak calculation

The system SHALL NOT expose a manual check-in endpoint. Business days MUST be computed strictly in `Europe/Amsterdam` (with automatic DST transitions) across all instances, with no `APP_TZ` override. A business day counts as checked in when `daily_checkins.learned_count > 0 OR daily_checkins.reviewed_count > 0` for that user on that date; rows with only `study_seconds > 0` MUST NOT count as checked-in days or extend the streak.

#### Scenario: First Learn graduation or Review submission checks in the day

- **WHEN** a user completes their first Learn graduation or Review submission of the business day
- **THEN** the system atomically upserts `daily_checkins` and `GET /api/home` reports the day as checked in with an updated `streak_days`

#### Scenario: Sprint duration alone does not trigger check-in

- **WHEN** a user finishes a targeted practice sprint without graduating a new word or submitting a review
- **THEN** `daily_checkins.study_seconds` increases, while `checked_in` remains `false` and `streak_days` does not increment

#### Scenario: Business day uses Europe/Amsterdam with automatic DST

- **WHEN** a server starts with `APP_TZ` set to a different timezone or processes a study write across a DST transition
- **THEN** the business day boundary is computed strictly in `Europe/Amsterdam` using automatic DST rules
