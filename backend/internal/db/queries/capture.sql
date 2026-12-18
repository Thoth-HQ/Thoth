-- name: CreateCapture :one
INSERT INTO user_captures(user_id,image_path,category,extracted_text,context,enhanced)
VALUES ($1,$2,$3,$4,$5,$6) RETURNING *;

-- name: GetCapture :one
SELECT * FROM user_captures WHERE user_id=$1 AND id=$2;

-- name: LockCapture :one
SELECT * FROM user_captures WHERE user_id=$1 AND id=$2 FOR UPDATE;

-- name: UpdateCapture :one
UPDATE user_captures SET category=coalesce(sqlc.narg(category),category),
 extracted_text=coalesce(sqlc.narg(extracted_text),extracted_text),
 context=coalesce(sqlc.narg(context),context), enhanced=enhanced OR sqlc.arg(enhance)::boolean,
 updated_at=clock_timestamp()
WHERE user_id=sqlc.arg(user_id) AND id=sqlc.arg(id) RETURNING *;

-- name: DeleteCapture :one
DELETE FROM user_captures WHERE user_id=$1 AND id=$2 RETURNING image_path;

-- name: CaptureUsage :one
SELECT coalesce((SELECT enhance_count FROM capture_daily_usage WHERE user_id=$1 AND usage_date=$2),0)::int;

-- name: SpendCaptureQuota :execrows
INSERT INTO capture_daily_usage(user_id,usage_date,enhance_count) VALUES ($1,$2,1)
ON CONFLICT(user_id,usage_date) DO UPDATE SET enhance_count=capture_daily_usage.enhance_count+1
WHERE capture_daily_usage.user_id=$1 AND capture_daily_usage.enhance_count<sqlc.arg(daily_limit)::int;

-- name: ListCaptures :many
WITH matches AS (
 SELECT c.id,c.category,left(c.extracted_text,160) AS excerpt,c.enhanced,c.created_at
 FROM user_captures c WHERE c.user_id=sqlc.arg(user_id) AND (sqlc.arg(category)::text='' OR c.category=sqlc.arg(category))
 AND (sqlc.arg(search)::text='' OR strpos(lower(c.extracted_text||' '||c.context),lower(sqlc.arg(search)))>0 OR EXISTS (
 SELECT 1 FROM capture_words cw WHERE cw.user_id=sqlc.arg(user_id) AND cw.capture_id=c.id AND strpos(lower(cw.lemma),lower(sqlc.arg(search)))>0))
), page AS (SELECT * FROM matches ORDER BY created_at DESC,id DESC LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset))
SELECT coalesce(p.id,0)::bigint AS id,coalesce(p.category,'')::text AS category,coalesce(p.excerpt,'')::text AS excerpt,
 coalesce(p.enhanced,false)::boolean AS enhanced,coalesce(p.created_at,now())::timestamptz AS created_at,
 counts.total,
 (SELECT count(*) FROM capture_words cw WHERE cw.user_id=sqlc.arg(user_id) AND cw.capture_id=p.id) AS word_count,
 (SELECT count(*) FROM capture_words cw WHERE cw.user_id=sqlc.arg(user_id) AND cw.capture_id=p.id AND cw.added_deck_id IS NOT NULL) AS added_count
FROM (SELECT count(*) AS total FROM matches) counts LEFT JOIN page p ON true ORDER BY p.created_at DESC,p.id DESC;

-- name: CaptureAnchors :many
SELECT cw.capture_id,c.category,cw.surface_form,cw.context_sentence,c.created_at
FROM capture_words cw JOIN user_captures c ON c.id=cw.capture_id AND c.user_id=cw.user_id
WHERE cw.user_id=$1 AND cw.word_id=sqlc.arg(word_id)::bigint ORDER BY c.created_at DESC,c.id DESC LIMIT 5;

-- name: CaptureWords :many
SELECT cw.lemma,cw.word_id,cw.surface_form,cw.context_sentence,cw.added_deck_id,
 coalesce(w.article,d.article,'')::text AS article,coalesce(w.pos,d.pos,'')::text AS pos,
 coalesce(w.senses->0->>'en',d.en_meaning,'')::text AS en,coalesce(up.status,'new')::text AS status
FROM capture_words cw LEFT JOIN words w ON w.id=cw.word_id LEFT JOIN dict_entries d ON d.lemma=cw.lemma
LEFT JOIN user_progress up ON up.user_id=$1 AND up.word_id=cw.word_id
WHERE cw.user_id=$1 AND cw.capture_id=$2
ORDER BY cw.word_id IS NULL,coalesce(up.status,'new')<>'new',cw.sort_order,cw.lemma;

-- name: RefreshCaptureWords :exec
WITH tokens AS (
 SELECT unnest(sqlc.arg(tokens)::text[]) AS token, unnest(sqlc.arg(surfaces)::text[]) AS surface,
 unnest(sqlc.arg(sentences)::text[]) AS sentence,generate_subscripts(sqlc.arg(tokens)::text[],1) AS ord
), candidates AS (
 SELECT t.*,t.token AS lemma FROM tokens t
 UNION ALL SELECT t.*,f.lemma FROM tokens t JOIN dict_forms f ON lower(f.form)=t.token
), hits AS (
 SELECT DISTINCT ON (a.lemma) a.lemma,a.surface,a.sentence,a.ord,w.id AS wid,
 CASE WHEN w.id IS NULL THEN 2 WHEN coalesce(up.status,'new')='new' THEN 0 ELSE 1 END AS priority
 FROM candidates a LEFT JOIN words w ON w.lemma=a.lemma LEFT JOIN dict_entries d ON d.lemma=a.lemma
 LEFT JOIN user_progress up ON up.user_id=sqlc.arg(user_id) AND up.word_id=w.id
 WHERE (w.id IS NOT NULL OR d.lemma IS NOT NULL) AND char_length(a.lemma) BETWEEN 1 AND 100
 ORDER BY a.lemma,a.ord
), chosen AS (SELECT * FROM hits ORDER BY priority,ord,lemma LIMIT 80),
 saved AS (
 INSERT INTO capture_words(user_id,capture_id,lemma,surface_form,context_sentence,word_id,in_words,sort_order)
 SELECT sqlc.arg(user_id),sqlc.arg(capture_id),lemma,surface,sentence,wid,wid IS NOT NULL,ord FROM chosen
 ON CONFLICT(capture_id,lemma) DO UPDATE SET surface_form=excluded.surface_form,context_sentence=excluded.context_sentence,
 word_id=excluded.word_id,in_words=excluded.in_words,sort_order=excluded.sort_order
 WHERE capture_words.user_id=sqlc.arg(user_id) RETURNING lemma
)
DELETE FROM capture_words cw WHERE cw.user_id=sqlc.arg(user_id) AND cw.capture_id=sqlc.arg(capture_id)
 AND NOT EXISTS (SELECT 1 FROM saved s WHERE s.lemma=cw.lemma);

-- name: DefaultCaptureDeck :one
INSERT INTO decks(owner_user_id,slug,name,is_public,series,level,source_type)
VALUES ($1,$2,'Captured',false,'user-custom','mixed','user')
ON CONFLICT(slug) DO UPDATE SET slug=excluded.slug WHERE decks.owner_user_id=$1 AND NOT decks.is_public
RETURNING id,name,content_version;

-- name: EnsureCaptureSettings :exec
INSERT INTO user_deck_settings(user_id,deck_id,is_active) VALUES ($1,$2,false) ON CONFLICT DO NOTHING;

-- name: LockCaptureDeck :one
SELECT id,name,content_version FROM decks WHERE owner_user_id=$1 AND id=$2 AND NOT is_public FOR UPDATE;

-- name: MarkCapturedWords :execrows
UPDATE capture_words SET added_deck_id=$3 WHERE user_id=$1 AND capture_id=$2 AND in_words AND word_id=ANY(sqlc.arg(word_ids)::bigint[]);

-- name: AddCapturedWords :execrows
INSERT INTO deck_words(deck_id,word_id,sort_order)
SELECT d.id, cw.word_id, (coalesce((SELECT max(dw.sort_order) FROM deck_words dw WHERE dw.deck_id=d.id),0)
 +row_number() OVER (ORDER BY cw.sort_order,cw.lemma))::int
FROM decks d JOIN capture_words cw ON cw.user_id=d.owner_user_id
WHERE d.owner_user_id=$1 AND NOT d.is_public AND d.id=$2 AND cw.capture_id=$3 AND cw.in_words AND cw.word_id=ANY(sqlc.arg(word_ids)::bigint[])
ON CONFLICT DO NOTHING;

-- name: BumpCaptureDeck :one
UPDATE decks SET content_version=content_version+1 WHERE owner_user_id=$1 AND id=$2 AND NOT is_public RETURNING content_version;

-- name: LockCaptureCapacity :exec
SELECT pg_advisory_xact_lock(hashtext('thoth.user_captures'), hashtext(sqlc.arg(user_id)::bigint::text));

-- name: CountUserCaptures :one
SELECT count(*) FROM user_captures WHERE user_id = $1;

-- name: ClearCapturedDeckWord :exec
UPDATE capture_words SET added_deck_id = NULL
WHERE user_id = $1 AND added_deck_id = $2 AND word_id = $3;

-- name: FindCaptureCommit :one
SELECT request_hash, response FROM capture_commit_operations
WHERE user_id = $1 AND operation_key = $2;

-- name: InsertCaptureCommit :exec
INSERT INTO capture_commit_operations (user_id, operation_key, capture_id, request_hash, response)
VALUES ($1, $2, $3, $4, $5);

-- name: DeleteCaptureCommits :exec
DELETE FROM capture_commit_operations WHERE user_id = $1 AND capture_id = $2;

-- name: EnqueueCaptureDelete :one
INSERT INTO capture_pending_deletes (user_id, image_path) VALUES ($1, $2) RETURNING id;

-- name: FinishCaptureDelete :exec
DELETE FROM capture_pending_deletes WHERE user_id = $1 AND id = $2;

-- name: ListPendingCaptureDeletes :many
-- Startup maintenance only. Each file and acknowledgement is scoped to the queued owner.
SELECT id, user_id, image_path FROM capture_pending_deletes WHERE id > $1 ORDER BY id LIMIT 100;
