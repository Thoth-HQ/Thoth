# Targeted Practice Specification

## Purpose

Defines targeted Dutch skill drills (article sprint, spelling, verb conjugation, sentence cloze, static V2/separable-verb grammar drills, and Audio Walk), sprint duration tracking, and strict isolation from formal FSRS scheduling.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior, including As-Is per-attempt mistake tracking endpoints (`POST /api/practice/attempts`, `GET /api/practice/mistakes`, `POST /api/practice/mistakes/dismiss`). Scheduled Phase 5 changes (removing Mistakes, per-attempt persistence, `user_mistakes`/`practice_attempts`/`learning_targets`, and extending sprint duration recording to Cloze and Grammar) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Strict isolation from formal FSRS scheduling

Targeted practice drills (`GET /api/practice/{articles,spelling,verbs,cloze}`, `POST /api/practice/sprint/finish`, and client-side grammar/Audio Walk drills) MUST NEVER modify `user_progress` FSRS cards, `due_at`, `review_logs`, or `user_deck_settings`.

#### Scenario: Completing a targeted drill leaves FSRS schedule untouched

- **WHEN** a user completes an Article Sprint, Spelling, Verb, Cloze, or Grammar drill
- **THEN** no `user_progress.due_at`, `fsrs_card`, or `review_logs` row is modified

### Requirement: Targeted drill question generation endpoints

The system SHALL expose authenticated endpoints for `/api/practice/{articles,spelling,verbs,cloze}` (cloze: `source=all|sentences`, `limit` 1–50, optional `sentence_id`/`word_id`), plus client-side grammar (`V2`, `Separable Verbs`) and `Audio Walk` drills. Cloze blanks MUST use 0-based Unicode code-point `[start, end)` offsets. Spelling and Audio Walk MUST include items without pre-recorded audio URLs.

#### Scenario: Cloze drill scopes sources strictly to the authenticated user

- **WHEN** User A requests `GET /api/practice/cloze?source=all&limit=10`
- **THEN** only User A's own favorite sentences are eligible; another user's sentences are never returned

#### Scenario: Separable verb without unique sentence-final particle degrades safely

- **WHEN** `BuildClozeBlanks` processes an unmarked separable verb whose particle is ambiguous or not sentence-final
- **THEN** it blanks only the verb stem and sets `degraded_single_blank: true`

#### Scenario: Removed capture cloze parameters return 400

- **WHEN** a client requests `GET /api/practice/cloze?source=captures` or includes a `capture_id` query parameter
- **THEN** the system rejects the request with HTTP `400 Bad Request`

#### Scenario: Spelling and Audio Walk include words and examples without pre-recorded MP3s

- **WHEN** a deck contains words with null or empty `audio_word_url` or examples with null `audio_url`
- **THEN** Spelling (`GET /api/practice/spelling` and local sampling) and Audio Walk include those words and examples instead of filtering them out, relying on the unified Dutch pronunciation fallback chain

### Requirement: Idempotent sprint completion and study duration accumulation

`POST /api/practice/sprint/finish` SHALL require one printable ASCII `Idempotency-Key` (≤ 128 bytes) and valid `total`, `correct`, and `duration_ms` across all 5 timed drills. It SHALL show round feedback and idempotently add `daily_checkins.study_seconds` without affecting check-ins or storing score history. `sprint_sessions` expire after 7 days; cleanup MUST preserve `study_seconds`.

#### Scenario: Missing or duplicate Idempotency-Key on sprint finish returns 400

- **WHEN** a client calls `POST /api/practice/sprint/finish` without a single valid printable ASCII `Idempotency-Key` header (≤ 128 bytes)
- **THEN** the system returns HTTP `400 Bad Request`

#### Scenario: Cloze and Grammar drills accumulate daily study seconds

- **WHEN** a user finishes a Cloze or Grammar drill
- **THEN** the client submits `POST /api/practice/sprint/finish` with a unique `Idempotency-Key` and `daily_checkins.study_seconds` increases once without triggering a daily check-in

#### Scenario: Replayed sprint finish does not double-count study seconds

- **WHEN** a client retries `POST /api/practice/sprint/finish` with the same `Idempotency-Key` within 7 days
- **THEN** `daily_checkins.study_seconds` is incremented only once

#### Scenario: Expired sprint idempotency record is pruned after 7 days without losing study seconds

- **WHEN** a `sprint_sessions` record is older than 7 days and cleanup runs
- **THEN** the expired `sprint_sessions` row is deleted while accumulated `daily_checkins.study_seconds` remains intact
