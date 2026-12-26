# Study Progress Specification

## Purpose

Defines cross-deck word progress sharing, word flags (`is_favorite`, `mastered` and unmaster recovery), automatic daily check-ins, study time accumulation, and home/statistics aggregation.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior. Scheduled Phase 5 changes (fixing business day strictly to `Europe/Amsterdam` by removing `APP_TZ`, removing `totals.mistakes` / weak counts, and removing `daily_review_limit`) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Cross-deck progress sharing per user and word

User progress in `user_progress` SHALL be keyed by `(user_id, word_id)` so a user's learning status (`new`, `learned`, `mastered`), FSRS card, and favorite flag are shared across all decks containing that word.

#### Scenario: Progress persists across deck switches

- **WHEN** a user learns or favorites a word in Deck A and later views the same word in Deck B
- **THEN** Deck B reflects the exact same status, schedule, and favorite flag

### Requirement: Word flags and reversible mastery

`PATCH /api/words/{id}/flags` SHALL allow users to toggle `is_favorite` and `mastered` on any existing word. Marking a word `mastered` removes it from Learn and Review queues while preserving its `fsrs_card` if present. Unmarking `mastered` (`mastered: false`) SHALL restore `status = 'learned'` when a prior FSRS card exists (re-entering Review immediately if due), or restore `status = 'new'` when no card exists, without altering `is_favorite`.

#### Scenario: Unmastering a previously learned word restores FSRS state

- **WHEN** a user marks a `learned` word as `mastered: true` and later sets `mastered: false`
- **THEN** the word returns to `status = 'learned'` with its original `fsrs_card` and `due_at` intact

#### Scenario: Unmastering an unlearned word restores new status

- **WHEN** a user marks a `new` word as `mastered: true` and later sets `mastered: false`
- **THEN** the word returns to `status = 'new'`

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

### Requirement: Home summary and historical statistics

`GET /api/home` SHALL return the user's active deck, today's bounded learn count (`daily_new_limit - today.learned_count`), total currently due review count (not capped by a daily review limit), today's check-in state, and `streak_days`. `GET /api/stats?days=N` (default 30) SHALL return daily check-in history, streak metrics, per-deck progress counts, and aggregate totals scoped exclusively to the authenticated user, without mistake or weak-word counts.

#### Scenario: Stats endpoint scopes all aggregates to the authenticated user

- **WHEN** User A calls `GET /api/stats?days=30`
- **THEN** returned check-ins, study seconds, and deck counts reflect only User A's records and omit retired mistake and weak-word totals
