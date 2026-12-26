# Spaced Review Specification

## Purpose

Defines cross-deck spaced repetition review (`Review`), inter-day `go-fsrs/v4` scheduling with timestamp clamping, `Again` in-session retesting, and atomic review submission.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior, including As-Is `daily_review_limit` and weak-word early review (`mode=weak`). Scheduled Phase 5 changes (removing Weak Words, removing `daily_review_limit`, enforcing `Idempotency-Key` with 7-day TTL, and adding schedule-version conflict detection) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Cross-deck due review session and queue

`GET /api/review/session` and `GET /api/review/queue` SHALL return all due learned words (`status = 'learned' AND due_at <= NOW()`) for the authenticated user across all decks (optionally filtered by `?deck_id=`), accompanied by `go-fsrs/v4` preview intervals for `good`, `hard`, and `again`. Due queues MUST NOT be capped by a daily review limit, while supporting batch pagination. Weak-word mode (`mode=weak`) MUST NOT be exposed.

#### Scenario: Due words surface across all decks

- **WHEN** a user switches active decks and requests `GET /api/review/session` without `deck_id`
- **THEN** due learned words from previously studied decks are still included in the review queue

#### Scenario: All due learned words remain reviewable without a daily review cap

- **WHEN** a user has 150 due learned words across their decks and requests `GET /api/review/session`
- **THEN** all due words are eligible for review across paginated batches without hitting a daily review cap

#### Scenario: Optional deck filter narrows review queue

- **WHEN** a user requests `GET /api/review/session?deck_id={id}`
- **THEN** only due learned words belonging to that deck are returned

### Requirement: Inter-day FSRS v4 scheduling with timestamp clamping

The scheduling engine SHALL use `go-fsrs/v4` with `EnableShortTerm = false` so scheduled `due_at` values remain inter-day. If the submission timestamp `now` is earlier than the card's `LastReview` (due to concurrent requests or clock skew), the engine MUST clamp `now` to `card.LastReview` so elapsed time is never negative.

#### Scenario: Out-of-order timestamp is clamped safely

- **WHEN** `SubmitReview` schedules a card whose `LastReview` is slightly ahead of `OccurredAt`
- **THEN** the FSRS engine clamps elapsed time to zero and produces a valid non-NaN next `due_at`

### Requirement: Atomic review submission and rating semantics

`POST /api/review/submit` SHALL accept `{word_id, rating: "good"|"hard"|"again", duration_ms?}` with an optional `Idempotency-Key` (until mandatory idempotency is introduced). In one DB transaction, it SHALL verify the word is `learned` and eligible (currently due or a same-day retest of a word already reviewed today), update `user_progress`, insert `review_logs`, count `daily_checkins.reviewed_count` once per unique word/day, and store keyed responses.

#### Scenario: Good or Hard rating advances FSRS schedule

- **WHEN** a user submits `rating: "good"` or `"hard"` for a due learned word
- **THEN** the system updates `fsrs_card`, `due_at`, and `reps`, and returns the updated state

#### Scenario: Again rating increments lapses and triggers in-session retest

- **WHEN** a user submits `rating: "again"` for a due word
- **THEN** the backend records the lapse in FSRS and `review_logs`, and the frontend re-inserts the word 3–5 words later in the active review queue for same-day retesting

#### Scenario: Same-day retest does not double-count daily reviewed_count

- **WHEN** a user rates a word `again` and subsequently passes the same-day retest with `good`
- **THEN** both submissions are logged in `review_logs`, while `daily_checkins.reviewed_count` counts that word only once for the business day

#### Scenario: Reviewing a non-learned or non-due regular word is rejected

- **WHEN** a client submits `POST /api/review/submit` for a word with `status != 'learned'` or a non-due word not reviewed earlier today
- **THEN** the system returns HTTP `409 Conflict` without modifying progress

#### Scenario: Conflicting Idempotency-Key payload returns 409

- **WHEN** a client reuses an existing `Idempotency-Key` with a different word ID or rating
- **THEN** the system returns HTTP `409 Conflict`
