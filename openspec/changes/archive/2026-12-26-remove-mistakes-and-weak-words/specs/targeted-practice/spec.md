# Targeted Practice Delta Specification

## MODIFIED Requirements

### Requirement: Strict isolation from formal FSRS scheduling

Targeted practice drills (`GET /api/practice/{articles,spelling,verbs,cloze}`, `POST /api/practice/sprint/finish`, and client-side grammar/Audio Walk drills) MUST NEVER modify `user_progress` FSRS cards, `due_at`, `review_logs`, or `user_deck_settings`.

#### Scenario: Completing a targeted drill leaves FSRS schedule untouched

- **WHEN** a user completes an Article Sprint, Spelling, Verb, Cloze, or Grammar drill
- **THEN** no `user_progress.due_at`, `fsrs_card`, or `review_logs` row is modified

### Requirement: Idempotent sprint completion and study duration accumulation

`POST /api/practice/sprint/finish` SHALL require a single non-empty `Idempotency-Key` header and valid `total`, `correct`, and `duration_ms` fields across all timed drills (Article Sprint, Spelling, Verb, Cloze, and Grammar). It SHALL display end-of-round summary feedback in the UI and idempotently accumulate `daily_checkins.study_seconds` for the authenticated user without incrementing `learned_count` or `reviewed_count` and without storing long-term per-session score history.

#### Scenario: Missing or duplicate Idempotency-Key on sprint finish returns 400

- **WHEN** a client calls `POST /api/practice/sprint/finish` without a single valid `Idempotency-Key` header
- **THEN** the system returns HTTP `400 Bad Request`

#### Scenario: Cloze and Grammar drills accumulate daily study seconds

- **WHEN** a user finishes a Cloze or Grammar drill
- **THEN** the client submits `POST /api/practice/sprint/finish` with a unique `Idempotency-Key` and `daily_checkins.study_seconds` increases once without triggering a daily check-in

#### Scenario: Replayed sprint finish does not double-count study seconds

- **WHEN** a client retries `POST /api/practice/sprint/finish` with the same `Idempotency-Key`
- **THEN** `daily_checkins.study_seconds` is incremented only once

## REMOVED Requirements

### Requirement: As-Is per-attempt mistake tracking (scheduled for Phase 5 removal)

**Reason**: Independent Mistake Notebook tracking, per-attempt persistence, and shared `learning_targets` duplicate FSRS/in-session retesting and add unnecessary schema and UI complexity.

**Migration**: Remove `POST /api/practice/attempts`, `GET /api/practice/mistakes`, `POST /api/practice/mistakes/dismiss`, `MistakesPage`, and retire `user_mistakes`, `practice_attempts`, and `learning_targets` via append-only migration `010_retire_mistakes_and_weak_words.sql`.
