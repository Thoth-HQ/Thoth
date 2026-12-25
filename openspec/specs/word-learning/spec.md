# Word Learning Specification

## Purpose

Defines the in-session new-word learning flow (`Learn`), including the 3-dot mastery state machine, Stage 0 multiple-choice distractors, local session undo/checkpointing, and atomic graduation into spaced repetition.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior. Scheduled Phase 5 changes (invalidating stale Learn queues on active-deck switch, mandatory `Idempotency-Key` with 7-day TTL, and deterministic distractor degradation to 3/2 options or active recall) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Learn session queue scoped to active deck and daily new limit

`GET /api/learn/session` SHALL return unlearned words (`user_progress` absent or `status = 'new'`) from the user's active deck ordered by `deck_words.sort_order`, capped by remaining daily new capacity (`daily_new_limit - today.learned_count`) for the current business day. Words already `learned` or `mastered` in any deck MUST be excluded.

#### Scenario: Remaining daily new quota caps the Learn queue

- **WHEN** a user has `daily_new_limit = 20` and has already graduated 15 new words today
- **THEN** `GET /api/learn/session` returns at most 5 unlearned words from the active deck

#### Scenario: Cross-deck learned words are not re-queued as new

- **WHEN** a word appears in both Deck A and Deck B and the user already graduated it in Deck A
- **THEN** switching to Deck B and requesting `GET /api/learn/session` excludes that word

### Requirement: Stage 0 distractor selection

For each Learn word, the system SHALL assemble Stage 0 multiple-choice options showing `pos` and concise English meaning, preferring up to 3 distractors from the same deck and part of speech, then degrading through same-deck/other-POS, global/same-POS, and global/other-POS while excluding target synonyms and duplicate normalized glosses. Learned or mastered words remain eligible as distractors so late-deck sessions retain variety.

#### Scenario: Target synonyms are excluded from distractors

- **WHEN** the system selects distractors for a word with listed synonyms
- **THEN** none of the returned distractor options match the word's synonyms or duplicate the target's normalized `(pos, en)` gloss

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

When a word reaches `stage == 3`, `POST /api/learn/graduate` SHALL accept `{word_id, had_errors, duration_ms?}` and an optional `Idempotency-Key` (As-Is). In one DB transaction, it SHALL initialize an inter-day FSRS card (`EnableShortTerm = false`, `Good` if error-free else `Hard`), set `status = 'learned'`, insert a `review_logs` row (`mode = 'learn'`), increment `daily_checkins.learned_count` (auto check-in), and save the response if keyed.

#### Scenario: Clean graduation initializes FSRS with Good

- **WHEN** a learner graduates a new word via `POST /api/learn/graduate` with `had_errors: false`
- **THEN** the system transitions the word to `learned` with an inter-day `due_at`, increments today's `learned_count` by 1, and records a `learn`/`good` log

#### Scenario: Replayed graduation with same Idempotency-Key returns stored result

- **WHEN** a client retries `POST /api/learn/graduate` with the same `Idempotency-Key` and identical payload
- **THEN** the system returns the stored response without re-running FSRS or incrementing `learned_count` a second time

#### Scenario: Conflicting Idempotency-Key payload returns 409

- **WHEN** a client sends a previously used `Idempotency-Key` with a different word ID or payload
- **THEN** the system returns HTTP `409 Conflict` without modifying state

#### Scenario: Daily new limit exceeded rejects graduation

- **WHEN** a user has already reached `daily_new_limit` for today and submits a new word to `POST /api/learn/graduate`
- **THEN** the system rejects the request with HTTP `409 Conflict`
