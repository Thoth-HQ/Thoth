# Targeted Practice Specification

## Purpose

Defines targeted Dutch skill drills (article sprint, spelling, verb conjugation, sentence cloze, static V2/separable-verb grammar drills, and Audio Walk), sprint duration tracking, and strict isolation from formal FSRS scheduling.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior, including As-Is per-attempt mistake tracking endpoints (`POST /api/practice/attempts`, `GET /api/practice/mistakes`, `POST /api/practice/mistakes/dismiss`). Scheduled Phase 5 changes (removing Mistakes, per-attempt persistence, `user_mistakes`/`practice_attempts`/`learning_targets`, and extending sprint duration recording to Cloze and Grammar) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Strict isolation from formal FSRS scheduling

Targeted practice drills (`GET /api/practice/{articles,spelling,verbs,cloze}`, `POST /api/practice/sprint/finish`, `POST /api/practice/attempts`, `GET /api/practice/mistakes`, `POST /api/practice/mistakes/dismiss`, and client-side grammar/Audio Walk drills) MUST NEVER modify `user_progress` FSRS cards, `due_at`, `review_logs`, or `user_deck_settings`.

#### Scenario: Completing a targeted drill leaves FSRS schedule untouched

- **WHEN** a user completes an Article Sprint, Spelling, Verb, Cloze, or Grammar drill
- **THEN** no `user_progress.due_at`, `fsrs_card`, or `review_logs` row is modified

### Requirement: Targeted drill question generation endpoints

The system SHALL provide authenticated drill endpoints for articles (`GET /api/practice/articles`), spelling (`GET /api/practice/spelling`), verbs (`GET /api/practice/verbs`), and cloze (`GET /api/practice/cloze?source=all|sentences|captures&limit=10`, range 1–50, optional `sentence_id`/`capture_id`/`word_id`), plus client-side static grammar (`V2`, `Separable Verbs`) and `Audio Walk` drills in `<DrillSession>`. Cloze blanks MUST use 0-based Unicode code-point `[start, end)` offsets.

#### Scenario: Cloze drill scopes sources strictly to the authenticated user

- **WHEN** User A requests `GET /api/practice/cloze?source=all&limit=10`
- **THEN** only User A's own favorite sentences and captures are eligible; another user's sentences are never returned

#### Scenario: Separable verb without unique sentence-final particle degrades safely

- **WHEN** `BuildClozeBlanks` processes an unmarked separable verb whose particle is ambiguous or not sentence-final
- **THEN** it blanks only the verb stem and sets `degraded_single_blank: true`

### Requirement: Idempotent sprint completion and study duration accumulation

`POST /api/practice/sprint/finish` SHALL require a single non-empty `Idempotency-Key` header and valid `total`, `correct`, and `duration_ms` fields. It SHALL record the sprint idempotently and accumulate `daily_checkins.study_seconds` for the authenticated user without incrementing `learned_count` or `reviewed_count`.

#### Scenario: Missing or duplicate Idempotency-Key on sprint finish returns 400

- **WHEN** a client calls `POST /api/practice/sprint/finish` without a single valid `Idempotency-Key` header
- **THEN** the system returns HTTP `400 Bad Request`

#### Scenario: Replayed sprint finish does not double-count study seconds

- **WHEN** a client retries `POST /api/practice/sprint/finish` with the same `Idempotency-Key`
- **THEN** `daily_checkins.study_seconds` is incremented only once

### Requirement: As-Is per-attempt mistake tracking (scheduled for Phase 5 removal)

In commit `b6db191`, `POST /api/practice/attempts` (requiring a single non-empty `Idempotency-Key` ≤ 128 chars), `GET /api/practice/mistakes?limit=10`, and `POST /api/practice/mistakes/dismiss` SHALL track per-user active mistakes (`open -> clearing -> resolved | dismissed`) scoped by JWT `user_id`, returning `409 Conflict` on conflicting idempotency payloads and `404 Not Found` when dismissing a missing mistake.

#### Scenario: Conflicting Idempotency-Key on practice attempt returns 409

- **WHEN** a client submits `POST /api/practice/attempts` reusing an `Idempotency-Key` with a different request payload
- **THEN** the system returns HTTP `409 Conflict`

#### Scenario: Dismissing a missing mistake returns 404

- **WHEN** a user calls `POST /api/practice/mistakes/dismiss` for a `(target_id, skill)` not in their mistake records
- **THEN** the system returns HTTP `404 Not Found`
