# Word Learning Specification

## Purpose

Defines the in-session new-word learning flow (`Learn`), including the 3-dot mastery state machine, Stage 0 multiple-choice distractors, local session undo/checkpointing, and atomic graduation into spaced repetition.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior. Scheduled Phase 5 changes (invalidating stale Learn queues on active-deck switch, mandatory `Idempotency-Key` with 7-day TTL, and deterministic distractor degradation to 3/2 options or active recall) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Learn session queue scoped to active deck and daily new limit

`GET /api/learn/session` SHALL return unlearned words (`user_progress` absent or `status = 'new'`) from the user's active deck ordered by `deck_words.sort_order`, capped by remaining daily new capacity (`daily_new_limit - today.learned_count`) for the current `Europe/Amsterdam` business day, along with the active deck's `deck_id` and `session_version`. Words already `learned` or `mastered` in any deck MUST be excluded.

#### Scenario: Remaining daily new quota caps the Learn queue

- **WHEN** a user has `daily_new_limit = 20` and has already graduated 15 new words today
- **THEN** `GET /api/learn/session` returns at most 5 unlearned words from the active deck

#### Scenario: Cross-deck learned words are not re-queued as new

- **WHEN** a word appears in both Deck A and Deck B and the user already graduated it in Deck A
- **THEN** switching to Deck B and requesting `GET /api/learn/session` excludes that word

#### Scenario: Learn session returns active deck ID and session version

- **WHEN** a user calls `GET /api/learn/session` or `GET /api/home`
- **THEN** the response includes the user's current `session_version` alongside the active deck metadata

### Requirement: Stage 0 distractor selection

For each Learn word, the system SHALL assemble up to 3 distractors showing `pos` and concise English meaning across same-deck/same-POS, same-deck/other-POS, global/same-POS, and global/other-POS while excluding synonyms and duplicate glosses. Sparse pools MUST degrade cleanly to 3 or 2 choices; when only the target remains (1 choice), Stage 0 MUST switch to active-recall reveal and self-grade (`Know` / `Don't know`, never auto-crediting a dot).

#### Scenario: Target synonyms are excluded from distractors

- **WHEN** the system selects distractors for a word with listed synonyms
- **THEN** none of the returned distractor options match the word's synonyms or duplicate the target's normalized `(pos, en)` gloss

#### Scenario: Sparse pool degrades to 3 or 2 multiple-choice options

- **WHEN** the eligible pool yields only 2 or 1 distinct valid distractors
- **THEN** Stage 0 displays 3 or 2 multiple-choice options respectively without blocking learning

#### Scenario: Single-option pool switches to active recall self-grade

- **WHEN** no distinct valid distractors exist and only the target choice is returned
- **THEN** Stage 0 renders a reveal prompt (`Show answer`) followed by `Know` / `Don't know` self-assessment and never auto-credits mastery

### Requirement: Three-dot in-session learning state machine

Each Learn word SHALL progress through 3 mastery dots (`stage: 0 -> 1 -> 2 -> 3`): Stage 0 is multiple-choice meaning recognition (article controlled by `hide_article_before_answer`), and Stages 1–2 are context recognition with non-penalizing hints. Correct non-graduating answers SHALL increment `stage` and re-insert after 5–8 other words; wrong answers or reveals SHALL keep `stage`, increment `session_errors` (max once/turn), and re-insert after 3–5 words.

#### Scenario: Correct non-graduating answer advances stage and requeues

- **WHEN** a learner answers a Stage 0 word correctly and taps `Next`
- **THEN** the word advances to Stage 1 and is re-inserted 5–8 words later in the session queue

#### Scenario: Wrong answer keeps stage and requeues sooner

- **WHEN** a learner selects a wrong option or taps `Show answer` on a Stage 1 word
- **THEN** `session_errors` increments by 1, the word stays at Stage 1, and it is re-inserted 3–5 words later

#### Scenario: Local undo only reverts uncommitted in-session steps

- **WHEN** a learner taps `Undo` during a Learn session
- **THEN** only the immediately preceding uncommitted local step is reverted; already-graduated, mastered, or server-committed actions are not undone

### Requirement: Atomic Learn graduation into FSRS

`POST /api/learn/graduate` SHALL require one printable ASCII `Idempotency-Key` (≤ 128 bytes, 7-day TTL) and `{word_id, had_errors, deck_id, session_version, duration_ms?}`. Valid replays MUST run first. For new writes, the transaction MUST verify matching active `deck_id`, `users.learn_session_version`, and deck membership (else `409`), then initialize FSRS (`EnableShortTerm = false`), log the review, increment `learned_count`, and store the response.

#### Scenario: Clean graduation initializes FSRS with Good

- **WHEN** a learner graduates a new word via `POST /api/learn/graduate` with `had_errors: false`, a valid `Idempotency-Key`, and current `deck_id`/`session_version`
- **THEN** the system transitions the word to `learned` with an inter-day `due_at`, increments `schedule_version` and today's `learned_count` by 1, and records a `learn`/`good` log

#### Scenario: Replayed graduation with same Idempotency-Key returns stored result

- **WHEN** a client retries `POST /api/learn/graduate` with the same `Idempotency-Key` and identical payload within the 7-day retention window
- **THEN** the system returns the stored response without re-running FSRS or incrementing `learned_count`, even if the active deck later changed

#### Scenario: Conflicting Idempotency-Key payload returns 409

- **WHEN** a client sends a previously used `Idempotency-Key` within 7 days with a different word ID or payload
- **THEN** the system returns HTTP `409 Conflict` without modifying state

#### Scenario: Daily new limit exceeded rejects graduation

- **WHEN** a user has already reached `daily_new_limit` for today and submits a new word to `POST /api/learn/graduate`
- **THEN** the system rejects the request with HTTP `409 Conflict`

#### Scenario: Missing or invalid Idempotency-Key returns 400

- **WHEN** a client calls `POST /api/learn/graduate` with a missing, blank, duplicate, non-ASCII, or >128-byte `Idempotency-Key` header
- **THEN** the system returns HTTP `400 Bad Request` without modifying state

#### Scenario: Stale Learn session after deck switch returns 409

- **WHEN** a client submits a new graduation carrying a `deck_id` or `session_version` from before an active-deck switch (even after switching back to the original deck)
- **THEN** the system returns HTTP `409 Conflict` without mutating progress or quotas
