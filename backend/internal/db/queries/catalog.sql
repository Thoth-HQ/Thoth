-- name: FindActiveDeck :one
SELECT d.id, d.slug, d.name, d.series, d.level, d.is_public, d.content_version, u.daily_new_limit, u.hide_article_before_answer, a.learn_session_version
FROM user_deck_settings u
JOIN users a ON a.id = u.user_id
JOIN decks d ON d.id = u.deck_id
WHERE u.user_id = $1 AND u.is_active AND (d.is_public OR d.owner_user_id = $1);

-- name: DeckAccessible :one
SELECT EXISTS (
    SELECT 1 FROM decks d
    WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)::bigint) AND d.id = sqlc.arg(deck_id)
);

-- name: ListDecks :many
SELECT d.id, d.slug, d.name, d.series, d.level, d.is_public, d.content_version,
       COALESCE(u.daily_new_limit, 20) AS daily_new_limit,
       COALESCE(u.hide_article_before_answer, FALSE) AS hide_article_before_answer,
       d.description, d.source_type,
       (u.deck_id IS NOT NULL OR COALESCE(d.owner_user_id = sqlc.arg(user_id)::bigint, FALSE))::boolean AS in_shelf,
       count(dw.word_id) AS total_words,
       count(*) FILTER (WHERE p.status = 'learned') AS learned_words,
       count(*) FILTER (WHERE p.status = 'mastered') AS mastered_words,
       COALESCE(u.is_active, FALSE) AS is_active
FROM decks d
LEFT JOIN user_deck_settings u ON u.deck_id = d.id AND u.user_id = sqlc.arg(user_id)
LEFT JOIN deck_words dw ON dw.deck_id = d.id
LEFT JOIN user_progress p ON p.word_id = dw.word_id AND p.user_id = sqlc.arg(user_id)
WHERE (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND (sqlc.narg(deck_id)::bigint IS NULL OR d.id = sqlc.narg(deck_id))
GROUP BY d.id, u.user_id, u.deck_id
ORDER BY d.id;

-- name: ListDeckDistractors :many
SELECT w.id AS word_id, COALESCE(w.pos, '') AS pos, COALESCE(w.senses->0->>'en', '')::text AS en, COALESCE(w.senses->0->>'zh', '')::text AS zh,
       w.lemma, TRUE AS same_deck
FROM deck_words dw JOIN words w ON w.id = dw.word_id
JOIN decks d ON d.id = dw.deck_id
WHERE dw.deck_id = sqlc.arg(deck_id) AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id)::bigint)
ORDER BY dw.sort_order, w.id
LIMIT sqlc.narg(candidate_limit)::int;

-- name: ListGlobalDistractors :many
SELECT w.id AS word_id, COALESCE(w.pos, '') AS pos, COALESCE(w.senses->0->>'en', '')::text AS en, COALESCE(w.senses->0->>'zh', '')::text AS zh,
       w.lemma, FALSE AS same_deck
FROM words w
ORDER BY w.id
LIMIT sqlc.narg(candidate_limit)::int;

-- name: WordExists :one
SELECT EXISTS (SELECT 1 FROM words WHERE id = sqlc.arg(word_id));

-- name: ListNewDeckWords :many
SELECT w.id, w.lemma, w.syllables,
       COALESCE(NULLIF(w.variants, 'null'::jsonb), '[]'::jsonb)::jsonb AS variants,
       w.is_reflexive, w.ipa, COALESCE(w.pos, '') AS pos,
       COALESCE(NULLIF(w.poses, 'null'::jsonb), '[]'::jsonb)::jsonb AS poses,
       w.article, w.plural, w.conjugations, w.senses, w.examples, w.collocations,
       w.derivatives, w.morphology, w.synonyms, w.audio_word_url,
       COALESCE(p.status, 'new') AS status, COALESCE(p.is_favorite, FALSE) AS is_favorite,
       p.due_at, COALESCE(p.reps, 0) AS reps, COALESCE(p.lapses, 0) AS lapses,
       (w.senses->0->>'en')::text AS en, COALESCE(w.senses->0->>'zh', '')::text AS zh,
       ARRAY(SELECT elem->>'word' FROM jsonb_array_elements(COALESCE(w.synonyms, '[]'::jsonb)) elem)::text[] AS excluded
FROM words w
JOIN deck_words dw ON dw.word_id = w.id
LEFT JOIN user_progress p ON p.word_id = w.id AND p.user_id = sqlc.arg(user_id)
JOIN decks d ON d.id = dw.deck_id
WHERE dw.deck_id = sqlc.arg(deck_id) AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id)) AND (p.word_id IS NULL OR p.status = 'new')
ORDER BY dw.sort_order, w.id
LIMIT sqlc.arg(remaining);

-- name: ListPacks :many
SELECT d.id, d.slug, d.name, d.series, d.level, d.is_public, d.content_version, count(dw.word_id) AS word_count
FROM decks d LEFT JOIN deck_words dw ON dw.deck_id = d.id
WHERE d.is_public OR d.owner_user_id = sqlc.arg(user_id)::bigint
GROUP BY d.id
ORDER BY d.is_public DESC, d.id;

-- name: PackIdentity :one
SELECT encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(jsonb_build_array(id, slug, content_version) ORDER BY id) FROM decks WHERE is_public AND owner_user_id IS NULL),
    (SELECT jsonb_agg(jsonb_build_array(id, lemma) ORDER BY id) FROM words)
)::text, 'UTF8')), 'hex')::text AS identity;

-- name: FindPack :one
SELECT d.slug, d.content_version
FROM decks d
WHERE d.id = sqlc.arg(deck_id) AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id)::bigint);

-- name: ListPackWords :many
SELECT sqlc.embed(w), dw.section
FROM deck_words dw JOIN words w ON w.id = dw.word_id
JOIN decks d ON d.id = dw.deck_id
WHERE dw.deck_id = sqlc.arg(deck_id) AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id)::bigint)
ORDER BY dw.sort_order, w.id;

-- name: ListReviewWords :many
SELECT * FROM words WHERE id = ANY(sqlc.arg(word_ids)::bigint[]);

-- name: ListArticlePracticeWords :many
SELECT w.id AS word_id, w.lemma, w.syllables, w.article,
       COALESCE(w.senses->0->>'en', '')::text AS en, COALESCE(w.senses->0->>'zh', '')::text AS zh, w.audio_word_url
FROM words w
LEFT JOIN user_progress p ON p.word_id = w.id AND p.user_id = sqlc.arg(user_id)
WHERE w.article IN ('de', 'het') AND EXISTS (
    SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
    WHERE dw.word_id = w.id AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id))
)
ORDER BY (p.word_id IS NOT NULL) DESC,
         EXISTS (SELECT 1 FROM deck_words dw JOIN user_deck_settings u ON u.deck_id = dw.deck_id
                 WHERE dw.word_id = w.id AND u.user_id = sqlc.arg(user_id) AND u.is_active) DESC,
         random()
LIMIT sqlc.arg(sample_limit);

-- name: ListSpellingPracticeWords :many
SELECT w.id AS word_id, w.lemma,
       COALESCE(NULLIF(w.variants, 'null'::jsonb), '[]'::jsonb)::jsonb AS variants,
       w.syllables, w.article, COALESCE(w.pos, '') AS pos,
       COALESCE(w.senses->0->>'en', '')::text AS en, COALESCE(w.senses->0->>'zh', '')::text AS zh, w.audio_word_url
FROM words w
LEFT JOIN user_progress p ON p.word_id = w.id AND p.user_id = sqlc.arg(user_id)
WHERE EXISTS (
    SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
    WHERE dw.word_id = w.id AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id))
)
ORDER BY (p.word_id IS NOT NULL) DESC,
         EXISTS (SELECT 1 FROM deck_words dw JOIN user_deck_settings u ON u.deck_id = dw.deck_id
                 WHERE dw.word_id = w.id AND u.user_id = sqlc.arg(user_id) AND u.is_active) DESC,
         random()
LIMIT sqlc.arg(sample_limit);

-- name: ListVerbPracticeWords :many
SELECT w.id AS word_id, w.lemma, w.syllables, w.is_reflexive,
       COALESCE(
           (SELECT s->>'en' FROM jsonb_array_elements(w.senses) WITH ORDINALITY AS t(s, ord)
            WHERE s->>'pos' = 'verb' AND COALESCE(s->>'en', '') <> ''
            ORDER BY ord LIMIT 1),
           w.senses->0->>'en',
           ''
       )::text AS en,
       COALESCE(
           (SELECT COALESCE(s->>'zh','') FROM jsonb_array_elements(w.senses) WITH ORDINALITY AS t(s, ord)
            WHERE s->>'pos' = 'verb' AND COALESCE(s->>'en', '') <> ''
            ORDER BY ord LIMIT 1),
           w.senses->0->>'zh',
           ''
       )::text AS zh,
       w.audio_word_url, w.conjugations
FROM words w
LEFT JOIN user_progress p ON p.word_id = w.id AND p.user_id = sqlc.arg(user_id)
WHERE w.conjugations IS NOT NULL AND w.conjugations <> 'null'::jsonb
  AND COALESCE(w.conjugations->>'present_sg', '') <> ''
  AND COALESCE(w.conjugations->>'past_sg', '') <> ''
  AND COALESCE(w.conjugations->>'past_pl', '') <> ''
  AND COALESCE(w.conjugations->>'past_participle', '') <> ''
  AND EXISTS (
      SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
      WHERE dw.word_id = w.id AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id))
  )
ORDER BY (p.word_id IS NOT NULL) DESC,
         EXISTS (SELECT 1 FROM deck_words dw JOIN user_deck_settings u ON u.deck_id = dw.deck_id
                 WHERE dw.word_id = w.id AND u.user_id = sqlc.arg(user_id) AND u.is_active) DESC,
         random()
LIMIT sqlc.arg(sample_limit);

-- name: DeckContainsWord :one
SELECT EXISTS (
    SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
    WHERE dw.deck_id = sqlc.arg(deck_id) AND dw.word_id = sqlc.arg(word_id)
      AND (d.is_public OR d.owner_user_id = sqlc.arg(user_id)::bigint)
);
