# Vocabulary Content Specification Delta

## MODIFIED Requirements

### Requirement: Canonical public word identity and stable IDs

Each Dutch entry in `words` SHALL have a unique normalized `lemma` and a `source` (`curated` default or `promoted`). Multi-POS homographs SHALL share one `words` record. Public imports and starter seeding MUST merge idempotently by `slug`/`lemma`, MAY upgrade a `promoted` row to `curated` in place, and MUST NEVER drop, truncate, or renumber existing `words.id` values.

#### Scenario: Existing word IDs and user progress survive public sync

- **WHEN** starter seeding or `scripts/sync_public.sh` runs against a database containing existing words and `user_progress` rows
- **THEN** existing `words.id` primary keys remain unchanged and all user progress foreign keys remain valid

#### Scenario: Curated public sync upgrades a previously promoted word in place

- **WHEN** `scripts/sync_public.sh` imports a curated word whose `lemma` already exists in `words` with `source = 'promoted'`
- **THEN** the existing `words.id` is preserved, `source` is updated to `'curated'`, curated metadata replaces placeholder fields, and existing `deck_words` and `user_progress` links remain intact
