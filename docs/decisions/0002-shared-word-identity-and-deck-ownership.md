# 0002: Shared Word Identity and Public/Private Deck Ownership

- **Status**: `Accepted` (word identity accepted at MVP Gate 5; single-table mixed deck ownership `Reconstructed`)
- **Date**: 2026-12-25

## Context

The same Dutch word (`lemma`) appears across multiple public decks (e.g., `dutch-essentials`, `dutch-general`, topical decks) and user-created private decks. Learners expect progress on a word to carry over when switching decks, and production content updates must not corrupt existing `user_progress` foreign keys.

- **Original historical motivation for storing public and private decks in one `decks` table (rather than separate tables)**: `Unknown / Pending Confirmation`.

## Decision

1. **Canonical word identity**: `words` is a single shared public table keyed by stable `id` and unique `lemma`. `user_progress` is keyed by `(user_id, word_id)`, sharing study status, FSRS state, and favorites across all decks containing that word.
2. **Lossless public sync**: Public imports (`scripts/sync_public.sh`) and starter seeding (`db seed-starter`) merge via staging tables or `ON CONFLICT (lemma) DO NOTHING`, preserving existing `words.id`. `DROP` or `TRUNCATE` of `words` in production is prohibited.
3. **Mixed public/private decks**: `decks` and `deck_words` hold both public and private decks, enforced by a database check constraint (`003_multi_deck_packs.sql`): either `(is_public = TRUE AND owner_user_id IS NULL)` or `(is_public = FALSE AND owner_user_id IS NOT NULL)`. Private deck mutations verify ownership inside the transaction; starter/public syncs roll back on slug collision with a private deck.

## Alternatives Considered

- **Per-deck word copies and per-deck user progress** — Rejected at MVP; would force learners to re-study the same word in every deck.
- **Drop-and-reload public vocabulary tables on sync** — Explicitly forbidden to protect `user_progress` foreign keys.
- **Separate `public_decks` and `user_decks` tables** — `Unknown / Pending Confirmation` whether evaluated when migration `003` was introduced.

## Consequences

- **Good**: Seamless cross-deck progress continuity, zero duplicate word metadata, and safe idempotent content refreshes.
- **Bad**: Every deck and deck-word query/mutation must check visibility (`is_public = TRUE OR owner_user_id = $user_id`) or ownership; homograph splitting by `lemma` is constrained by the unique `lemma` key.
- **Neutral**: Public sync must restrict membership updates to public unowned decks so private decks are never touched.

## References

- [docs/Architecture.md](../Architecture.md#3-data-ownership--schema-summary)
- [backend/internal/db/migrations/001_init.sql](../../backend/internal/db/migrations/001_init.sql)
- [backend/internal/db/migrations/003_multi_deck_packs.sql](../../backend/internal/db/migrations/003_multi_deck_packs.sql)
- [backend/internal/infra/persistence/admin/starter.go](../../backend/internal/infra/persistence/admin/starter.go)
- Commit `e80586a`
