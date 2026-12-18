-- name: ListPublicDecksForPackVerify :many
SELECT d.id, d.slug, d.content_version, count(dw.word_id)::bigint AS word_count
FROM decks d LEFT JOIN deck_words dw ON dw.deck_id = d.id
WHERE d.is_public AND d.owner_user_id IS NULL
GROUP BY d.id
ORDER BY d.id;

-- name: AdminDatabaseCounts :one
SELECT (SELECT count(*) FROM users)::bigint AS users,
       (SELECT count(*) FROM decks WHERE is_public AND owner_user_id IS NULL)::bigint AS public_decks,
       (SELECT count(*) FROM decks WHERE NOT is_public)::bigint AS private_decks,
       (SELECT count(*) FROM words)::bigint AS words,
       (SELECT count(*) FROM dict_entries)::bigint AS dict_entries,
       (SELECT count(*) FROM corpus_sentences)::bigint AS corpus_sentences,
       (SELECT count(*) FROM user_captures)::bigint AS user_captures,
       (SELECT count(*) FROM capture_pending_deletes)::bigint AS capture_pending_deletes;
