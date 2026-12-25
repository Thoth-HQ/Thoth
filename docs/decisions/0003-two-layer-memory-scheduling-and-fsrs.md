# 0003: Two-Layer Memory Scheduling and Cross-Day FSRS

- **Status**: `Accepted` (MVP Gate 2; reaffirmed 2026-12-25)
- **Date**: 2026-12-25

## Context

Vocabulary acquisition requires rapid in-session reinforcement for new or missed words without forcing learners to wait on minute-level timers, alongside long-term cross-day spaced repetition.

- **Original historical motivation for choosing FSRS v4 over alternatives (e.g., SM-2) at MVP inception**: `Unknown / Pending Confirmation`.

## Decision

Separate scheduling into two layers:

1. **In-session short-term layer (client-side)**:
   - **Learn**: Starts at 0 of 3 green dots. Correct answers advance 1 dot; wrong answers keep the current dot count. Non-graduating correct answers re-insert the word after **5–8 other words**; wrong answers re-insert after **3–5 other words** (at the tail if fewer words remain). Reaching 3 dots graduates the word to the server (`Good` if zero errors, `Hard` if any error occurred).
   - **Review `Again`**: Updates FSRS on the server and re-inserts the word in-session after **3–5 other words** until passed.
2. **Cross-day long-term layer (server-side FSRS v4)**:
   - Uses `go-fsrs/v4` with `EnableShortTerm = false` and enforces a minimum 24-hour graduation interval.
   - Clamps scheduling timestamps so `Review` and `PreviewIntervals` never evaluate earlier than `LastReview` (protecting against clock skew).
   - FSRS parameters are not exposed as user-facing settings.

## Alternatives Considered

- **Original MVP alternatives (e.g., SM-2, Leitner)**: `Unknown / Pending Confirmation`.
- **FSRS minute-level short-term scheduling (`EnableShortTerm = true`)** — Rejected in 2026-12 review because timer-based waits interrupt continuous study flows.
- **Adaptive expanding in-session intervals** — Rejected in 2026-12 review due to lack of empirical advantage over current word-count re-queueing and unnecessary churn to tested code.
- **Shifting re-insertion to literal 1-based positions 3–5 (only 2–4 intervening words)** — Rejected in 2026-12 review; existing code and tests already implement 3–5 intervening words, so docs were aligned to code.

## Consequences

- **Good**: Continuous, timer-free in-session drilling paired with proven cross-day FSRS scheduling; clear split between ephemeral session state and durable card state.
- **Bad**: Un-graduated in-session Learn progress is client-side and discarded on deck switch or full session reset; concurrency and out-of-order multi-device ratings require explicit server-side version checks (see [ADR-0004](./0004-atomic-study-writes-and-idempotency.md)).
- **Neutral**: Targeted practice drills remain decoupled from FSRS card state.

## References

- [backend/internal/domain/srs/engine.go](../../backend/internal/domain/srs/engine.go)
- [frontend/src/session/learnMachine.ts](../../frontend/src/session/learnMachine.ts)
- Commits `0936819`, `54a0ce4`, `c1b7fe4`
