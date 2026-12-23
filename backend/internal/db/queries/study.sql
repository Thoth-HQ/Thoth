-- name: LockIdempotencyKey :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg(operation_key), $1));

-- name: FindStudyOperation :one
SELECT operation, word_id, response, request_hash
FROM study_operations
WHERE user_id = $1 AND operation_key = $2;

-- name: InsertStudyOperation :exec
INSERT INTO study_operations (user_id, operation_key, operation, word_id, response, request_hash)
VALUES ($1, $2, $3, $4, $5, $6);

-- name: LockUserDeckSettings :exec
SELECT pg_advisory_xact_lock(hashtext('thoth.user_deck_settings'), hashtext(sqlc.arg(user_id)::bigint::text));

-- name: InsertDefaultActiveDeck :exec
INSERT INTO user_deck_settings (user_id, deck_id, is_active)
SELECT sqlc.arg(user_id)::bigint, d.id, TRUE
FROM decks d
WHERE d.is_public = TRUE
ORDER BY (d.slug = 'dutch-essentials') DESC, (d.slug = 'dutch-general') DESC, d.id
LIMIT 1
ON CONFLICT DO NOTHING;

-- name: ActivateDefaultDeckIfNone :exec
UPDATE user_deck_settings AS u
SET is_active = TRUE, updated_at = now()
WHERE u.user_id = sqlc.arg(user_id)
  AND u.deck_id = (
      SELECT d.id FROM decks d WHERE d.is_public = TRUE
      ORDER BY (d.slug = 'dutch-essentials') DESC, (d.slug = 'dutch-general') DESC, d.id LIMIT 1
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
SELECT status, fsrs_card, due_at, reps, lapses, consecutive_lapses, sync_seq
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
       COALESCE(max(reviewed_count), 0)::int AS reviewed_count,
       COALESCE(max(study_seconds), 0)::int AS study_seconds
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
SELECT to_char(checkin_date, 'YYYY-MM-DD') AS date, learned_count, reviewed_count, study_seconds
FROM daily_checkins
WHERE user_id = sqlc.arg(user_id)
  AND checkin_date > sqlc.arg(today)::date - sqlc.arg(days)::int
  AND checkin_date <= sqlc.arg(today)
ORDER BY checkin_date;

-- name: GetProgressTotals :one
SELECT count(*) FILTER (WHERE status = 'learned') AS learned,
       count(*) FILTER (WHERE status = 'mastered') AS mastered,
       count(*) FILTER (WHERE is_favorite) AS favorites,
       count(*) FILTER (WHERE status = 'learned' AND consecutive_lapses >= 2) AS weak,
       (SELECT count(*) FROM user_word_notes n WHERE n.user_id = sqlc.arg(user_id)) AS notes,
       (SELECT count(*) FROM user_favorite_examples f WHERE f.user_id = sqlc.arg(user_id)) AS sentences,
       (SELECT count(*) FROM user_mistakes m WHERE m.user_id = sqlc.arg(user_id) AND m.state IN ('open', 'clearing')) AS mistakes,
       COALESCE((SELECT c.study_seconds FROM daily_checkins c
                 WHERE c.user_id = sqlc.arg(user_id) AND c.checkin_date = sqlc.arg(today)), 0)::int AS today_study_seconds
FROM user_progress p
WHERE p.user_id = sqlc.arg(user_id);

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
    (SELECT word_id FROM eligible WHERE NOT retest ORDER BY due_at, word_id
     LIMIT LEAST(sqlc.arg(remaining)::int, sqlc.narg(batch_limit)::int))
    UNION ALL
    SELECT word_id FROM eligible WHERE retest
)
SELECT p.word_id, p.fsrs_card, p.status, p.is_favorite, p.due_at, p.reps, p.lapses
FROM queue q JOIN user_progress p ON p.user_id = sqlc.arg(user_id) AND p.word_id = q.word_id
ORDER BY p.due_at, p.word_id
LIMIT COALESCE(sqlc.narg(batch_limit)::int, sqlc.arg(daily_review_limit)::int);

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
RETURNING sync_seq, consecutive_lapses;

-- name: InsertReviewLog :exec
INSERT INTO review_logs (user_id, word_id, mode, rating, reviewed_at, duration_ms)
VALUES ($1, $2, $3, $4, $5, sqlc.narg(duration_ms)::int);

-- name: UpsertDailyCheckin :exec
INSERT INTO daily_checkins AS c (user_id, checkin_date, learned_count, reviewed_count, study_seconds)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (user_id, checkin_date) DO UPDATE SET
    learned_count = c.learned_count + excluded.learned_count,
    reviewed_count = c.reviewed_count + excluded.reviewed_count,
    study_seconds = c.study_seconds + excluded.study_seconds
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

-- name: CountWeakWords :one
SELECT count(*)
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'learned' AND p.consecutive_lapses >= 2
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ));

-- name: ListWeakWords :many
SELECT w.id, w.lemma, w.syllables,
       COALESCE(NULLIF(w.variants, 'null'::jsonb), '[]'::jsonb)::jsonb AS variants,
       w.is_reflexive, w.ipa, COALESCE(w.pos, '') AS pos,
       COALESCE(NULLIF(w.poses, 'null'::jsonb), '[]'::jsonb)::jsonb AS poses,
       w.article, w.plural, w.conjugations, w.senses, w.examples, w.collocations,
       w.derivatives, w.morphology, w.synonyms, w.audio_word_url,
       COALESCE(p.status, 'new') AS status, COALESCE(p.is_favorite, FALSE) AS is_favorite,
       p.due_at, COALESCE(p.reps, 0) AS reps, COALESCE(p.lapses, 0) AS lapses
FROM user_progress p JOIN words w ON w.id = p.word_id
WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'learned' AND p.consecutive_lapses >= 2
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = w.id AND dw.deck_id = sqlc.narg(deck_id)
  ))
ORDER BY p.consecutive_lapses DESC, p.updated_at DESC, w.id
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)::bigint;

-- name: ListWeakReviewQueue :many
SELECT p.word_id, p.fsrs_card, p.status, p.is_favorite, p.due_at, p.reps, p.lapses
FROM user_progress p
WHERE p.user_id = sqlc.arg(user_id) AND p.status = 'learned' AND p.consecutive_lapses >= 2
  AND (sqlc.narg(deck_id)::bigint IS NULL OR EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND dw.word_id = p.word_id AND dw.deck_id = sqlc.narg(deck_id)
  ))
ORDER BY p.consecutive_lapses DESC, p.updated_at DESC, p.word_id
LIMIT sqlc.arg(queue_limit);

-- name: GetUserPreferences :one
SELECT auto_play, article_colors, syllable_breaks, review_batch_size
FROM user_preferences WHERE user_id = $1;

-- name: UpsertUserPreferences :one
INSERT INTO user_preferences AS p (user_id, auto_play, article_colors, syllable_breaks, review_batch_size)
VALUES (sqlc.arg(user_id), COALESCE(sqlc.narg(auto_play)::text, 'all'),
        COALESCE(sqlc.narg(article_colors)::boolean, TRUE), COALESCE(sqlc.narg(syllable_breaks)::boolean, TRUE),
        COALESCE(sqlc.narg(review_batch_size)::int, 0))
ON CONFLICT (user_id) DO UPDATE SET
    auto_play = COALESCE(sqlc.narg(auto_play), p.auto_play),
    article_colors = COALESCE(sqlc.narg(article_colors), p.article_colors),
    syllable_breaks = COALESCE(sqlc.narg(syllable_breaks), p.syllable_breaks),
    review_batch_size = COALESCE(sqlc.narg(review_batch_size), p.review_batch_size),
    updated_at = now()
WHERE p.user_id = sqlc.arg(user_id)
RETURNING auto_play, article_colors, syllable_breaks, review_batch_size;

-- name: GetWordNote :one
SELECT w.id AS word_id, COALESCE(n.note, '') AS note, n.updated_at
FROM words w LEFT JOIN user_word_notes n ON n.word_id = w.id AND n.user_id = sqlc.arg(user_id)
WHERE w.id = sqlc.arg(word_id);

-- name: UpsertWordNote :one
INSERT INTO user_word_notes AS n (user_id, word_id, note)
SELECT sqlc.arg(user_id)::bigint, w.id, sqlc.arg(note)::text FROM words w WHERE w.id = sqlc.arg(word_id)
ON CONFLICT (user_id, word_id) DO UPDATE SET note = excluded.note, updated_at = now()
WHERE n.user_id = sqlc.arg(user_id)
RETURNING word_id, note, updated_at;

-- name: DeleteWordNote :one
WITH deleted AS (
    DELETE FROM user_word_notes WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id)
)
SELECT id FROM words WHERE id = sqlc.arg(word_id);

-- name: CountWordNotes :one
SELECT count(*) FROM user_word_notes WHERE user_id = $1;

-- name: ListWordNotes :many
SELECT w.id AS word_id, w.lemma, w.article, COALESCE(w.senses->0->>'en', '')::text AS en,
       w.audio_word_url, n.note, n.updated_at
FROM user_word_notes n JOIN words w ON w.id = n.word_id
WHERE n.user_id = sqlc.arg(user_id)
ORDER BY n.updated_at DESC, w.id
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)::bigint;

-- name: ListWordNotesAfter :many
SELECT w.id AS word_id, w.lemma, w.article, COALESCE(w.senses->0->>'en', '')::text AS en,
       w.audio_word_url, n.note, n.updated_at
FROM user_word_notes n JOIN words w ON w.id = n.word_id
WHERE n.user_id = sqlc.arg(user_id) AND n.word_id > sqlc.arg(after_id)::bigint
ORDER BY n.word_id ASC
LIMIT sqlc.arg(page_size);

-- name: CountFavoriteExamples :one
SELECT count(*) FROM user_favorite_examples WHERE user_id = $1;

-- name: ListFavoriteExamples :many
SELECT id, word_id, nl, en, audio_url, source_type, created_at,
       COALESCE(NULLIF(target_forms, 'null'::jsonb), '[]'::jsonb)::jsonb AS target_forms
FROM user_favorite_examples WHERE user_id = sqlc.arg(user_id)
ORDER BY created_at DESC, id DESC
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)::bigint;

-- name: ListFavoriteExamplesAfter :many
SELECT id, word_id, nl, en, audio_url, source_type, created_at,
       COALESCE(NULLIF(target_forms, 'null'::jsonb), '[]'::jsonb)::jsonb AS target_forms
FROM user_favorite_examples
WHERE user_id = sqlc.arg(user_id) AND id > sqlc.arg(after_id)::bigint
ORDER BY id ASC
LIMIT sqlc.arg(page_size);

-- name: UpsertFavoriteExample :one
INSERT INTO user_favorite_examples AS f (user_id, word_id, nl, en, audio_url, source_type, target_forms)
SELECT sqlc.arg(user_id)::bigint, sqlc.narg(word_id)::bigint, sqlc.arg(nl)::text,
       sqlc.arg(en)::text, sqlc.narg(audio_url)::text, sqlc.arg(source_type)::text, sqlc.arg(target_forms)::jsonb
WHERE sqlc.narg(word_id)::bigint IS NULL OR EXISTS (SELECT 1 FROM words WHERE id = sqlc.narg(word_id))
ON CONFLICT (user_id, nl) DO UPDATE SET
    word_id = excluded.word_id, en = excluded.en, audio_url = excluded.audio_url, source_type = excluded.source_type,
    target_forms = excluded.target_forms
WHERE f.user_id = sqlc.arg(user_id)
RETURNING id, word_id, nl, en, audio_url, source_type, created_at, target_forms, (xmax = 0)::boolean AS created;

-- name: DeleteFavoriteExample :one
DELETE FROM user_favorite_examples WHERE id = $1 AND user_id = $2 RETURNING id;

-- name: FindSprintSession :one
SELECT total, correct, duration_ms FROM sprint_sessions WHERE user_id = $1 AND operation_key = $2;

-- name: InsertSprintSession :execrows
INSERT INTO sprint_sessions (user_id, operation_key, total, correct, duration_ms, created_at)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (user_id, operation_key) DO NOTHING;

-- name: ExportWords :many
SELECT up.word_id, w.lemma, w.article, w.pos, w.plural,
       COALESCE(w.senses->0->>'en','')::text AS en,
       COALESCE(w.senses->0->>'nl','')::text AS nl,
       COALESCE(w.examples->0->>'nl','')::text AS example_nl,
       COALESCE(w.examples->0->>'en','')::text AS example_en,
       up.status, up.is_favorite, up.reps, up.lapses, up.consecutive_lapses,
       COALESCE(n.note,'')::text AS note, up.updated_at
FROM user_progress up
JOIN words w ON w.id = up.word_id
LEFT JOIN user_word_notes n ON n.user_id = sqlc.arg(user_id) AND n.word_id = up.word_id
WHERE up.user_id = sqlc.arg(user_id) AND CASE sqlc.arg(scope)::text
    WHEN 'all' THEN up.status IN ('learned','mastered') OR up.is_favorite
    WHEN 'favorites' THEN up.is_favorite
    WHEN 'learned' THEN up.status = 'learned'
    WHEN 'mastered' THEN up.status = 'mastered'
    WHEN 'weak' THEN up.status = 'learned' AND up.consecutive_lapses >= 2
    ELSE false END
ORDER BY up.updated_at DESC, up.word_id LIMIT 10001;

-- name: ExportNotes :many
SELECT n.word_id, w.lemma, w.article, COALESCE(w.senses->0->>'en','')::text AS en, n.note, n.updated_at
FROM user_word_notes n JOIN words w ON w.id = n.word_id
WHERE n.user_id = sqlc.arg(user_id)
ORDER BY n.updated_at DESC, n.word_id LIMIT 10001;

-- name: ExportSentences :many
SELECT id, word_id, nl, en, source_type, created_at
FROM user_favorite_examples WHERE user_id = sqlc.arg(user_id)
ORDER BY created_at DESC, id DESC LIMIT 10001;

-- name: FindPracticeAttempt :one
SELECT request_hash, response FROM practice_attempts WHERE user_id = $1 AND operation_key = $2;

-- name: InsertPracticeAttempt :exec
INSERT INTO practice_attempts (user_id, operation_key, request_hash, target_id, skill, exercise_type,
    prompt_hash, correct, hint_used, error_code, duration_ms, occurred_at, response)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, sqlc.narg(duration_ms)::int, $11, $12);

-- name: UpsertLearningTarget :one
INSERT INTO learning_targets (kind, word_id, target_key)
VALUES ($1, sqlc.narg(word_id)::bigint, $2)
ON CONFLICT (target_key) DO UPDATE SET target_key = learning_targets.target_key
RETURNING id, kind, word_id;

-- name: GetUserMistakeForUpdate :one
SELECT user_id, target_id, skill, state, last_error_code, last_prompt_hash, sample_prompt, lapse_count, updated_at
FROM user_mistakes WHERE user_id = $1 AND target_id = $2 AND skill = $3 FOR UPDATE;

-- name: UpsertUserMistake :exec
INSERT INTO user_mistakes (user_id, target_id, skill, state, last_error_code, last_prompt_hash, sample_prompt, lapse_count, updated_at)
VALUES (sqlc.arg(user_id), sqlc.arg(target_id), sqlc.arg(skill), sqlc.arg(state), sqlc.arg(last_error_code),
        sqlc.arg(last_prompt_hash), sqlc.arg(sample_prompt), sqlc.arg(lapse_count), sqlc.arg(updated_at))
ON CONFLICT (user_id, target_id, skill) DO UPDATE SET
    state = excluded.state, last_error_code = excluded.last_error_code, last_prompt_hash = excluded.last_prompt_hash,
    sample_prompt = excluded.sample_prompt, lapse_count = excluded.lapse_count, updated_at = excluded.updated_at
WHERE user_mistakes.user_id = sqlc.arg(user_id);

-- name: CountActiveMistakes :one
SELECT count(*) FROM user_mistakes WHERE user_id = $1 AND state IN ('open', 'clearing');

-- name: ListActiveMistakes :many
SELECT m.target_id, m.skill, m.state, m.last_error_code, m.last_prompt_hash, m.sample_prompt, m.lapse_count, m.updated_at,
       t.kind AS target_kind, t.target_key, t.word_id, COALESCE(w.lemma, '')::text AS lemma, w.article,
       COALESCE(w.senses->0->>'en', '')::text AS en, w.audio_word_url
FROM user_mistakes m JOIN learning_targets t ON t.id = m.target_id LEFT JOIN words w ON w.id = t.word_id
WHERE m.user_id = $1 AND m.state IN ('open', 'clearing')
ORDER BY m.updated_at DESC, m.target_id, m.skill LIMIT $2;

-- name: DismissUserMistake :one
UPDATE user_mistakes SET state = 'dismissed', updated_at = $4
WHERE user_id = $1 AND target_id = $2 AND skill = $3 RETURNING target_id, skill, state;

-- name: ListWordExamplesForMistakes :many
SELECT id, examples FROM words WHERE id = ANY(sqlc.arg(word_ids)::bigint[]);

-- name: ListClozeSentenceCandidates :many
SELECT f.id AS source_id, f.word_id, f.nl, f.en, f.audio_url, f.target_forms,
       COALESCE(w.lemma, '')::text AS lemma, w.article, w.syllables,
       COALESCE(w.conjugations->>'is_separable' = 'true', FALSE)::boolean AS is_separable
FROM user_favorite_examples f LEFT JOIN words w ON w.id = f.word_id
WHERE f.user_id = sqlc.arg(user_id)
  AND (sqlc.narg(sentence_id)::bigint IS NULL OR f.id = sqlc.narg(sentence_id))
  AND (sqlc.narg(word_id)::bigint IS NULL OR f.word_id = sqlc.narg(word_id))
  AND (f.word_id IS NOT NULL OR f.target_forms <> '[]'::jsonb)
ORDER BY f.created_at DESC, f.id DESC LIMIT sqlc.arg(candidate_limit);

-- name: ListClozeCaptureCandidates :many
SELECT cw.capture_id AS source_id, cw.word_id, cw.context_sentence AS nl, cw.surface_form,
       COALESCE(w.lemma, cw.lemma)::text AS lemma, w.article, w.syllables,
       COALESCE(w.conjugations->>'is_separable' = 'true', FALSE)::boolean AS is_separable
FROM capture_words cw JOIN user_captures c ON c.id = cw.capture_id AND c.user_id = cw.user_id
LEFT JOIN words w ON w.id = cw.word_id
WHERE cw.user_id = sqlc.arg(user_id)
  AND (sqlc.narg(capture_id)::bigint IS NULL OR cw.capture_id = sqlc.narg(capture_id))
  AND (sqlc.narg(word_id)::bigint IS NULL OR cw.word_id = sqlc.narg(word_id))
  AND cw.context_sentence <> '' AND cw.surface_form <> ''
ORDER BY c.created_at DESC, cw.capture_id DESC, cw.sort_order, cw.lemma LIMIT sqlc.arg(candidate_limit);
