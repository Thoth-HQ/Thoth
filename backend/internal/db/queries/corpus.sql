-- name: FindWordCorpusContext :one
SELECT id, lemma, plural, variants, conjugations, examples
FROM words WHERE id = $1;

-- name: FindCorpusLemmaContext :one
SELECT id, lemma, plural, variants, conjugations, examples
FROM words WHERE lemma IN (sqlc.arg(lemma)::text, lower(sqlc.arg(lemma)))
ORDER BY (lemma = sqlc.arg(lemma)) DESC LIMIT 1;

-- name: ListWordFormsForLemma :many
SELECT DISTINCT form FROM dict_forms
WHERE (lemma = $1 OR lower(lemma) = lower($1)) AND btrim(form) <> ''
ORDER BY form LIMIT 24;

-- name: SearchCorpusFTS :many
SELECT id, nl, en, register, word_count
FROM corpus_sentences
WHERE nl_tsv @@ to_tsquery('dutch', sqlc.arg(ts_query)::text)
  AND (sqlc.arg(register)::text = '' OR register = sqlc.arg(register))
  AND NOT (nl = ANY(sqlc.arg(exclude_nl)::text[]))
  AND (sqlc.arg(must_pattern)::text = '' OR nl ~* sqlc.arg(must_pattern))
ORDER BY CASE WHEN sqlc.arg(boost_pattern)::text <> '' AND nl ~* sqlc.arg(boost_pattern) THEN 0 ELSE 1 END,
         quality_score DESC, word_count ASC, id ASC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: SearchCorpusTrigram :many
SELECT id, nl, en, register, word_count
FROM corpus_sentences
WHERE nl ILIKE sqlc.arg(like_pattern)::text ESCAPE '\'
  AND (sqlc.arg(register)::text = '' OR register = sqlc.arg(register))
  AND NOT (nl = ANY(sqlc.arg(exclude_nl)::text[]))
  AND (sqlc.arg(must_pattern)::text = '' OR nl ~* sqlc.arg(must_pattern))
ORDER BY CASE WHEN sqlc.arg(boost_pattern)::text <> '' AND nl ~* sqlc.arg(boost_pattern) THEN 0 ELSE 1 END,
         quality_score DESC, word_count ASC, id ASC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);
