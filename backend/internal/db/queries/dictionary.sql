-- name: LookupToken :one
WITH tokens AS NOT MATERIALIZED (
    SELECT ARRAY[
        sqlc.arg(token)::text, lower(sqlc.arg(token)),
        NULLIF(sqlc.arg(fallback)::text, ''), lower(NULLIF(sqlc.arg(fallback), ''))
    ] AS forms
), candidates AS (
    SELECT w.lemma FROM words w CROSS JOIN tokens WHERE w.lemma = ANY(tokens.forms)
    UNION
    SELECT f.lemma FROM dict_forms f CROSS JOIN tokens WHERE f.form = ANY(tokens.forms)
    UNION
    SELECT de.lemma FROM dict_entries de CROSS JOIN tokens WHERE de.lemma = ANY(tokens.forms)
), matches AS (
    SELECT c.lemma, w.id AS word_id, COALESCE(w.article, de.article) AS article, w.plural,
           COALESCE(w.ipa, de.ipa) AS ipa, COALESCE(w.pos, de.pos) AS pos,
           w.poses, w.senses, w.conjugations, w.collocations, w.morphology, de.entries, COALESCE(w.audio_word_url, '') AS audio_url,
           COALESCE(de.en_meaning, '') ~* '^(inflection|plural|past participle|present participle|comparative|superlative|diminutive|obsolete spelling|alternative form|archaic) of ' AS stub
    FROM candidates c
    LEFT JOIN words w USING (lemma)
    LEFT JOIN dict_entries de USING (lemma)
), ranked AS (
    SELECT *, row_number() OVER (ORDER BY
        (sqlc.arg(token) <> sqlc.arg(fallback) AND lemma IN (sqlc.arg(token), lower(sqlc.arg(token)))) DESC,
        (word_id IS NOT NULL AND lower(lemma) = lower(sqlc.arg(token))) DESC,
        (word_id IS NOT NULL) DESC, stub,
        (sqlc.arg(token) <> sqlc.arg(fallback) AND lemma IN (sqlc.arg(fallback), lower(sqlc.arg(fallback)))) DESC,
        (sqlc.arg(token) = lower(sqlc.arg(token)) AND lemma = lower(lemma)) DESC,
        jsonb_array_length(entries) DESC NULLS LAST, length(lemma), lemma
    ) AS rank
    FROM matches
)
SELECT lemma, word_id, article, plural, ipa, pos, poses, senses, conjugations, collocations, morphology, entries, audio_url,
       ARRAY(SELECT jsonb_build_object('lemma',r.lemma,'pos',r.pos,'article',r.article,'is_separable',r.conjugations->'is_separable')::text
             FROM ranked r WHERE r.rank > 1 AND NOT r.stub ORDER BY r.rank LIMIT 3)::text[] AS related,
       ARRAY(SELECT r.lemma FROM ranked r WHERE r.rank > 1 AND NOT r.stub ORDER BY r.rank LIMIT 3)::text[] AS alternatives
FROM ranked
WHERE rank = 1;

-- name: FindWordAudioByLemma :one
SELECT COALESCE(audio_word_url, '') AS audio_word_url
FROM words
WHERE lemma IN (sqlc.arg(lemma)::text, lower(sqlc.arg(lemma))) AND audio_word_url <> ''
ORDER BY (lemma = sqlc.arg(lemma)) DESC
LIMIT 1;

-- name: FindUserWordFavorite :one
SELECT EXISTS (SELECT 1 FROM user_progress
 WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id) AND is_favorite) AS favorite;

-- name: SearchDictionary :many
WITH hits AS (
    SELECT f.lemma, true AS from_form FROM dict_forms f
    WHERE lower(f.form) = lower(sqlc.arg(query)::text)
    UNION ALL
    (SELECT w.lemma, false FROM words w
     WHERE lower(w.lemma) LIKE lower(sqlc.arg(prefix)::text) ESCAPE '\'
     ORDER BY char_length(w.lemma), w.lemma LIMIT 40)
    UNION ALL
    (SELECT d.lemma, false FROM dict_entries d
     WHERE lower(d.lemma) LIKE lower(sqlc.arg(prefix)::text) ESCAPE '\'
     ORDER BY (lower(d.lemma) = lower(sqlc.arg(query))) DESC,
        COALESCE(d.en_meaning, '') ~* '^(inflection|plural|past participle|present participle|comparative|superlative|diminutive|obsolete spelling|alternative form|archaic) of ',
        char_length(d.lemma), d.lemma LIMIT 40)
), candidates AS (
    SELECT h.lemma, bool_or(h.from_form)::boolean AS from_form FROM hits h GROUP BY h.lemma
)
SELECT c.lemma, c.from_form, w.id AS word_id, COALESCE(w.article,d.article) AS article,
       COALESCE(w.pos,d.pos) AS pos,
       COALESCE(NULLIF(w.senses->0->>'en',''), d.entries->0->'senses'->>0, d.en_meaning, '')::text AS en, COALESCE(w.senses->0->>'zh', '')::text AS zh
FROM candidates c
LEFT JOIN words w ON w.lemma = c.lemma
LEFT JOIN dict_entries d ON d.lemma = c.lemma
ORDER BY (lower(c.lemma) = lower(sqlc.arg(query))) DESC, c.from_form DESC,
         (w.id IS NOT NULL) DESC,
         (w.id IS NULL AND COALESCE(d.en_meaning, '') ~* '^(inflection|plural|past participle|present participle|comparative|superlative|diminutive|obsolete spelling|alternative form|archaic) of '),
         char_length(c.lemma), c.lemma
LIMIT sqlc.arg(max_results)::int;
