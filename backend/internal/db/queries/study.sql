-- name: LockIdempotencyKey :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg(operation_key), $1));

-- name: FindStudyOperation :one
SELECT operation, word_id, response
FROM study_operations
WHERE user_id = $1 AND operation_key = $2;

-- name: InsertStudyOperation :exec
INSERT INTO study_operations (user_id, operation_key, operation, word_id, response)
VALUES ($1, $2, $3, $4, $5);

-- name: LockUserDeckSettings :exec
SELECT pg_advisory_xact_lock(hashtext('thoth.user_deck_settings'), hashtext(sqlc.arg(user_id)::bigint::text));

-- name: InsertDefaultActiveDeck :exec
INSERT INTO user_deck_settings (user_id, deck_id, is_active)
SELECT sqlc.arg(user_id)::bigint, d.id, TRUE
FROM decks d
WHERE d.is_public = TRUE
ORDER BY (d.slug = 'dutch-general') DESC, d.id
LIMIT 1
ON CONFLICT DO NOTHING;

-- name: ActivateDefaultDeckIfNone :exec
UPDATE user_deck_settings AS u
SET is_active = TRUE, updated_at = now()
WHERE u.user_id = sqlc.arg(user_id)
  AND u.deck_id = (
      SELECT d.id FROM decks d WHERE d.is_public = TRUE
      ORDER BY (d.slug = 'dutch-general') DESC, d.id LIMIT 1
  )
  AND NOT EXISTS (
      SELECT 1 FROM user_deck_settings a WHERE a.user_id = sqlc.arg(user_id) AND a.is_active
  );

-- name: ActivateOwnedFallbackIfNone :exec
UPDATE user_deck_settings AS u
SET is_active = TRUE, updated_at = now()
WHERE u.user_id = sqlc.arg(user_id)
  AND u.deck_id = (
      SELECT d.id FROM decks d
      WHERE d.owner_user_id = sqlc.arg(user_id) AND d.id <> sqlc.arg(excluded_id)
      ORDER BY d.id LIMIT 1
  )
  AND NOT EXISTS (
      SELECT 1 FROM user_deck_settings a WHERE a.user_id = sqlc.arg(user_id) AND a.is_active
  );

-- name: DeactivateOtherDecks :exec
UPDATE user_deck_settings
SET is_active = FALSE, updated_at = now()
WHERE user_id = $1 AND is_active AND deck_id <> $2;

-- name: UpsertUserDeckSettings :exec
INSERT INTO user_deck_settings AS u (
    user_id, deck_id, daily_new_limit, daily_review_limit, hide_article_before_answer, is_active
) VALUES (
    sqlc.arg(user_id), sqlc.arg(deck_id),
    COALESCE(sqlc.narg(daily_new_limit)::int, 20),
    COALESCE(sqlc.narg(daily_review_limit)::int, 100),
    COALESCE(sqlc.narg(hide_article_before_answer)::boolean, FALSE),
    COALESCE(sqlc.narg(is_active)::boolean, FALSE)
)
ON CONFLICT (user_id, deck_id) DO UPDATE SET
    daily_new_limit = COALESCE(sqlc.narg(daily_new_limit), u.daily_new_limit),
    daily_review_limit = COALESCE(sqlc.narg(daily_review_limit), u.daily_review_limit),
    hide_article_before_answer = COALESCE(sqlc.narg(hide_article_before_answer), u.hide_article_before_answer),
    is_active = COALESCE(sqlc.narg(is_active), u.is_active),
    updated_at = now()
WHERE u.user_id = sqlc.arg(user_id);

-- name: EnsureUserProgress :exec
INSERT INTO user_progress (user_id, word_id, status)
VALUES ($1, $2, 'new')
ON CONFLICT (user_id, word_id) DO NOTHING;

-- name: LockUserProgressForGraduate :one
SELECT status, due_at, reps, lapses, sync_seq
FROM user_progress
WHERE user_id = $1 AND word_id = $2
FOR UPDATE;

-- name: LockUserProgressForReview :one
SELECT status, fsrs_card, due_at, reps, lapses, sync_seq
FROM user_progress
WHERE user_id = $1 AND word_id = $2
FOR UPDATE;

-- name: LockUserProgressForFlags :one
SELECT status, (fsrs_card IS NOT NULL)::boolean AS has_card
FROM user_progress
WHERE user_id = $1 AND word_id = $2
FOR UPDATE;

-- name: GetTodayCheckin :one
SELECT COALESCE(max(learned_count), 0)::int AS learned_count,
       COALESCE(max(reviewed_count), 0)::int AS reviewed_count
FROM daily_checkins
WHERE user_id = $1 AND checkin_date = $2;

-- name: GetStreakDays :one
WITH activity AS (
    SELECT sqlc.arg(today)::date - checkin_date AS age,
           row_number() OVER (ORDER BY checkin_date DESC) - 1 AS position
    FROM daily_checkins
    WHERE user_id = sqlc.arg(user_id) AND checkin_date <= sqlc.arg(today)
      AND (learned_count > 0 OR reviewed_count > 0)
)
SELECT count(*) FROM activity
WHERE age - position = (SELECT min(age) FROM activity) AND age - position <= 1;

-- name: CountHomeBounded :one
SELECT
    (SELECT count(*) FROM (
        SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
        LEFT JOIN user_progress up ON up.word_id = dw.word_id AND up.user_id = sqlc.arg(user_id)
        WHERE dw.deck_id = sqlc.arg(deck_id) AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND COALESCE(up.status, 'new') = 'new'
        LIMIT sqlc.arg(learn_cap)
    ) n) AS learn_remaining,
    (SELECT count(*) FROM (
        SELECT 1 FROM user_progress p
        WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'learned' AND p.due_at <= sqlc.arg(occurred_at)::timestamptz
        LIMIT sqlc.arg(review_cap)
    ) r) AS review_due;

-- name: ListCheckinsWindow :many
SELECT to_char(checkin_date, 'YYYY-MM-DD') AS date, learned_count, reviewed_count
FROM daily_checkins
WHERE user_id = sqlc.arg(user_id)
  AND checkin_date > sqlc.arg(today)::date - sqlc.arg(days)::int
  AND checkin_date <= sqlc.arg(today)
ORDER BY checkin_date;

-- name: GetProgressTotals :one
SELECT count(*) FILTER (WHERE status = 'learned') AS learned,
       count(*) FILTER (WHERE status = 'mastered') AS mastered,
       count(*) FILTER (WHERE is_favorite) AS favorites
FROM user_progress
WHERE user_id = $1;

-- name: ListReviewQueue :many
WITH latest AS (
    SELECT DISTINCT ON (l.word_id) l.word_id, l.rating
    FROM review_logs l
    WHERE l.user_id = sqlc.arg(user_id) AND l.mode = 'review'
      AND l.reviewed_at >= sqlc.arg(day_start) AND l.reviewed_at < sqlc.arg(day_end)
    ORDER BY l.word_id, l.reviewed_at DESC, l.id DESC
), eligible AS (
    SELECT p.word_id, p.due_at, COALESCE(l.rating = 'again', FALSE) AS retest
    FROM user_progress p LEFT JOIN latest l ON l.word_id = p.word_id
    WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'learned'
      AND (p.due_at <= sqlc.arg(occurred_at)::timestamptz OR l.rating = 'again')
      AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
          SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
          WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = p.word_id AND dw.deck_id = sqlc.narg(deck_id)
      ))
), queue AS (
    (SELECT word_id FROM eligible WHERE NOT retest ORDER BY due_at, word_id LIMIT sqlc.arg(remaining))
    UNION ALL
    SELECT word_id FROM eligible WHERE retest
)
SELECT p.word_id, p.fsrs_card, p.status, p.is_favorite, p.due_at, p.reps, p.lapses
FROM queue q JOIN user_progress p ON p.user_id = sqlc.arg(user_id) AND p.word_id = q.word_id
ORDER BY p.due_at, p.word_id
LIMIT sqlc.arg(daily_review_limit);

-- name: GetLatestSameDayReviewRating :one
SELECT rating FROM review_logs
WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id) AND mode = 'review'
  AND reviewed_at >= sqlc.arg(day_start) AND reviewed_at < sqlc.arg(day_end)
ORDER BY reviewed_at DESC, id DESC
LIMIT 1;

-- name: HasSameDayReview :one
SELECT EXISTS (
    SELECT 1 FROM review_logs
    WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id) AND mode = 'review'
      AND reviewed_at >= sqlc.arg(day_start) AND reviewed_at < sqlc.arg(day_end)
);

-- name: UpdateProgressScheduled :one
UPDATE user_progress
SET status = 'learned', fsrs_card = sqlc.arg(fsrs_card), due_at = sqlc.arg(due_at)::timestamptz,
    reps = sqlc.arg(reps), lapses = sqlc.arg(lapses),
    consecutive_lapses = CASE WHEN sqlc.arg(is_lapse)::boolean THEN consecutive_lapses + 1 ELSE 0 END,
    sync_seq = nextval('user_progress_sync_seq'),
    last_review_at = sqlc.arg(occurred_at)::timestamptz, updated_at = sqlc.arg(occurred_at)
WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id)
RETURNING sync_seq;

-- name: InsertReviewLog :exec
INSERT INTO review_logs (user_id, word_id, mode, rating, reviewed_at)
VALUES ($1, $2, $3, $4, $5);

-- name: UpsertDailyCheckin :exec
INSERT INTO daily_checkins AS c (user_id, checkin_date, learned_count, reviewed_count)
VALUES ($1, $2, $3, $4)
ON CONFLICT (user_id, checkin_date) DO UPDATE SET
    learned_count = c.learned_count + excluded.learned_count,
    reviewed_count = c.reviewed_count + excluded.reviewed_count
WHERE c.user_id = $1;

-- name: UpdateWordFlags :one
UPDATE user_progress
SET status = sqlc.arg(status), is_favorite = COALESCE(sqlc.narg(is_favorite)::boolean, is_favorite),
    sync_seq = nextval('user_progress_sync_seq'), updated_at = sqlc.arg(occurred_at)
WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id)
RETURNING word_id, is_favorite, sync_seq;

-- name: CountFavoriteWords :one
SELECT count(*)
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.is_favorite = TRUE
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ));

-- name: ListFavoriteWords :many
SELECT w.id, w.lemma, w.syllables,
       COALESCE(NULLIF(w.variants, 'null'::jsonb), '[]'::jsonb)::jsonb AS variants,
       w.is_reflexive, w.ipa, COALESCE(w.pos, '') AS pos,
       COALESCE(NULLIF(w.poses, 'null'::jsonb), '[]'::jsonb)::jsonb AS poses,
       w.article, w.plural, w.conjugations, w.senses, w.examples, w.collocations,
       w.derivatives, w.morphology, w.synonyms, w.audio_word_url,
       COALESCE(p.status, 'new') AS status, COALESCE(p.is_favorite, FALSE) AS is_favorite,
       p.due_at, COALESCE(p.reps, 0) AS reps, COALESCE(p.lapses, 0) AS lapses
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.is_favorite = TRUE
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ))
ORDER BY p.updated_at DESC, w.id
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)::bigint;

-- name: CountMasteredWords :one
SELECT count(*)
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'mastered'
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ));

-- name: ListMasteredWords :many
SELECT w.id, w.lemma, w.syllables,
       COALESCE(NULLIF(w.variants, 'null'::jsonb), '[]'::jsonb)::jsonb AS variants,
       w.is_reflexive, w.ipa, COALESCE(w.pos, '') AS pos,
       COALESCE(NULLIF(w.poses, 'null'::jsonb), '[]'::jsonb)::jsonb AS poses,
       w.article, w.plural, w.conjugations, w.senses, w.examples, w.collocations,
       w.derivatives, w.morphology, w.synonyms, w.audio_word_url,
       COALESCE(p.status, 'new') AS status, COALESCE(p.is_favorite, FALSE) AS is_favorite,
       p.due_at, COALESCE(p.reps, 0) AS reps, COALESCE(p.lapses, 0) AS lapses
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'mastered'
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ))
ORDER BY p.updated_at DESC, w.id
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)::bigint;

-- name: CountLearnedWords :one
SELECT count(*)
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'learned'
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ));

-- name: ListLearnedWords :many
SELECT w.id, w.lemma, w.syllables,
       COALESCE(NULLIF(w.variants, 'null'::jsonb), '[]'::jsonb)::jsonb AS variants,
       w.is_reflexive, w.ipa, COALESCE(w.pos, '') AS pos,
       COALESCE(NULLIF(w.poses, 'null'::jsonb), '[]'::jsonb)::jsonb AS poses,
       w.article, w.plural, w.conjugations, w.senses, w.examples, w.collocations,
       w.derivatives, w.morphology, w.synonyms, w.audio_word_url,
       COALESCE(p.status, 'new') AS status, COALESCE(p.is_favorite, FALSE) AS is_favorite,
       p.due_at, COALESCE(p.reps, 0) AS reps, COALESCE(p.lapses, 0) AS lapses
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'learned'
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ))
ORDER BY p.updated_at DESC, w.id
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)::bigint;

-- name: PullProgress :many
SELECT word_id, status, is_favorite, due_at, reps, lapses, consecutive_lapses, sync_seq, updated_at
FROM user_progress
WHERE user_id = sqlc.arg(user_id) AND sync_seq > 0 AND sync_seq > sqlc.arg(since_seq)
ORDER BY sync_seq
LIMIT sqlc.arg(page_size);

-- name: CreateCustomDeck :one
INSERT INTO decks (slug, name, description, level, is_public, owner_user_id, series, source_type)
VALUES (sqlc.arg(slug), sqlc.arg(name), sqlc.arg(description), sqlc.arg(level), FALSE,
        sqlc.arg(user_id)::bigint, 'user-custom', 'user')
RETURNING id;

-- name: FindDeckMembership :one
SELECT d.owner_user_id, d.content_version, COALESCE(u.is_active, FALSE) AS is_active
FROM decks d LEFT JOIN user_deck_settings u ON u.deck_id = d.id AND u.user_id = sqlc.arg(user_id)
WHERE d.id = sqlc.arg(deck_id) AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id))
FOR NO KEY UPDATE OF d;

-- name: DeleteCustomDeck :exec
DELETE FROM decks WHERE id = sqlc.arg(deck_id) AND owner_user_id = sqlc.arg(user_id)::bigint;

-- name: RemoveShelfDeck :exec
DELETE FROM user_deck_settings WHERE user_id = $1 AND deck_id = $2;

-- name: UpsertDeckWord :execrows
INSERT INTO deck_words (deck_id, word_id, sort_order, section)
VALUES (sqlc.arg(deck_id), sqlc.arg(word_id),
        COALESCE((SELECT max(dw.sort_order) FROM deck_words dw WHERE dw.deck_id = sqlc.arg(deck_id)), 0) + 1,
        sqlc.arg(section))
ON CONFLICT (deck_id, word_id) DO UPDATE SET section = EXCLUDED.section
WHERE deck_words.section IS DISTINCT FROM EXCLUDED.section;

-- name: DeleteDeckWord :one
DELETE FROM deck_words WHERE deck_id = $1 AND word_id = $2 RETURNING word_id;

-- name: BumpDeckVersion :one
UPDATE decks SET content_version = content_version + 1
WHERE id = sqlc.arg(deck_id) AND owner_user_id = sqlc.arg(user_id)::bigint
RETURNING content_version;
