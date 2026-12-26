-- name: CaptureUsage :one
SELECT coalesce((SELECT enhance_count FROM capture_daily_usage WHERE user_id=$1 AND usage_date=$2),0)::int;

-- name: SpendCaptureQuota :execrows
INSERT INTO capture_daily_usage(user_id,usage_date,enhance_count) VALUES ($1,$2,1)
ON CONFLICT(user_id,usage_date) DO UPDATE SET enhance_count=capture_daily_usage.enhance_count+1
WHERE capture_daily_usage.user_id=$1 AND capture_daily_usage.enhance_count<sqlc.arg(daily_limit)::int;

-- name: MatchCaptureWords :many
WITH tokens AS (
 SELECT unnest(sqlc.arg(tokens)::text[]) AS token, unnest(sqlc.arg(surfaces)::text[]) AS surface,
 unnest(sqlc.arg(sentences)::text[]) AS sentence,generate_subscripts(sqlc.arg(tokens)::text[],1) AS ord
), candidates AS (
 SELECT t.*,t.token AS lemma FROM tokens t
 UNION ALL SELECT t.*,f.lemma FROM tokens t JOIN dict_forms f ON lower(f.form)=t.token
), hits AS (
 SELECT DISTINCT ON (a.lemma) a.lemma,a.surface,a.sentence,a.ord,coalesce(w.id,0)::bigint AS word_id,
 coalesce(w.article,d.article,'')::text AS article,coalesce(w.pos,d.pos,'')::text AS pos,
 coalesce(w.senses->0->>'en',d.en_meaning,'')::text AS en, COALESCE(w.senses->0->>'zh', '')::text AS zh,coalesce(up.status,'new')::text AS status,
 CASE WHEN w.id IS NULL THEN 2 WHEN coalesce(up.status,'new')='new' THEN 0 ELSE 1 END AS priority
 FROM candidates a LEFT JOIN words w ON w.lemma=a.lemma LEFT JOIN dict_entries d ON d.lemma=a.lemma
 LEFT JOIN user_progress up ON up.user_id=sqlc.arg(user_id) AND up.word_id=w.id
 WHERE (w.id IS NOT NULL OR d.lemma IS NOT NULL) AND char_length(a.lemma) BETWEEN 1 AND 100
 ORDER BY a.lemma,a.ord
)
SELECT lemma::text, surface::text, sentence::text, word_id, article, pos, en, zh, status
FROM hits ORDER BY priority,ord,lemma LIMIT 80;
