-- name: ListStudio :many
SELECT sqlc.embed(m), COALESCE(p.status,'unread')::text AS status,
       COALESCE(p.progress_sec,0)::int AS progress_sec, COALESCE(p.scroll_ratio,0)::real AS scroll_ratio
FROM studio_media_items m LEFT JOIN user_studio_progress p
  ON p.media_item_id=m.id AND p.user_id=sqlc.arg(user_id)
WHERE m.source=sqlc.arg(source)
  AND (sqlc.arg(channel)::text='' OR m.channel=sqlc.arg(channel))
  AND (sqlc.narg(month_start)::timestamptz IS NULL OR
       (m.published_at >= sqlc.narg(month_start) AND m.published_at < sqlc.narg(month_end)::timestamptz))
  AND (sqlc.arg(status)::text='all' OR COALESCE(p.status,'unread')=sqlc.arg(status))
  AND strpos(lower(m.title),lower(sqlc.arg(search)::text))>0
  AND (sqlc.narg(before_time)::timestamptz IS NULL OR (m.published_at,m.id)<(sqlc.narg(before_time),sqlc.arg(before_id)::bigint))
ORDER BY m.published_at DESC,m.id DESC LIMIT sqlc.arg(page_size);

-- name: GetStudio :one
SELECT sqlc.embed(m), COALESCE(p.status,'unread')::text AS status,
       COALESCE(p.progress_sec,0)::int AS progress_sec, COALESCE(p.scroll_ratio,0)::real AS scroll_ratio
FROM studio_media_items m LEFT JOIN user_studio_progress p
  ON p.media_item_id=m.id AND p.user_id=sqlc.arg(user_id)
WHERE m.id=sqlc.arg(id);

-- name: SaveStudio :one
INSERT INTO studio_media_items (source, external_id, channel, title, url, published_at, duration_sec, youtube_id, summary)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
ON CONFLICT (source,external_id) DO UPDATE SET
 channel=COALESCE(NULLIF(NULLIF(excluded.channel,''),'Unsaved'),studio_media_items.channel),
 title=excluded.title,url=excluded.url,published_at=CASE WHEN excluded.channel='Unsaved' THEN studio_media_items.published_at ELSE excluded.published_at END,
 duration_sec=COALESCE(excluded.duration_sec,studio_media_items.duration_sec),
 youtube_id=excluded.youtube_id,summary=CASE WHEN excluded.channel='Unsaved' THEN studio_media_items.summary ELSE excluded.summary END,updated_at=now()
RETURNING id;

-- name: SetStudioProgress :one
INSERT INTO user_studio_progress (user_id,media_item_id,status,progress_sec,scroll_ratio)
SELECT sqlc.arg(user_id)::bigint,m.id,sqlc.arg(status)::text,sqlc.arg(progress_sec)::int,sqlc.arg(scroll_ratio)::real
FROM studio_media_items m WHERE m.id=sqlc.arg(media_item_id)
ON CONFLICT (user_id,media_item_id) DO UPDATE SET status=excluded.status,
 progress_sec=excluded.progress_sec,scroll_ratio=excluded.scroll_ratio,updated_at=now()
RETURNING updated_at;

-- name: StudioHighlights :many
SELECT lower(w.lemma)::text AS lemma,p.word_id,p.status,p.lapses,p.is_favorite
FROM user_progress p JOIN words w ON p.word_id=w.id
WHERE p.user_id=$1 AND (p.status='learned' OR p.lapses>=2 OR p.is_favorite);

-- name: LockStudioDefault :exec
SELECT pg_advisory_xact_lock(hashtext('thoth.studio.deck'),hashtext(sqlc.arg(user_id)::bigint::text));

-- name: StudioDeck :one
SELECT id,name,is_public FROM decks
WHERE (is_public OR owner_user_id=sqlc.arg(user_id)::bigint)
 AND (id=sqlc.narg(deck_id)::bigint OR (sqlc.narg(deck_id) IS NULL AND NOT is_public AND name='Studio'))
ORDER BY (slug='studio-' || sqlc.arg(user_id)::bigint::text) DESC,id LIMIT 1 FOR NO KEY UPDATE;

-- name: StudioWord :one
SELECT id,lemma,article,ipa,pos,source,COALESCE(senses->0->>'en','')::text AS en,
 COALESCE(senses->0->>'zh','')::text AS zh FROM words
WHERE lower(lemma)=lower(sqlc.arg(token)::text)
ORDER BY (lemma=sqlc.arg(token)) DESC, id LIMIT 1;

-- name: StudioDictionary :one
WITH candidates AS (
 SELECT e.lemma FROM dict_entries e WHERE lower(e.lemma)=lower(sqlc.arg(token)::text)
 UNION
 SELECT f.lemma FROM dict_forms f WHERE lower(f.form)=lower(sqlc.arg(token))
)
SELECT d.* FROM candidates c JOIN dict_entries d ON d.lemma=c.lemma
ORDER BY COALESCE(d.en_meaning,'') ~* '^(inflection|plural|past participle|present participle|comparative|superlative|diminutive|obsolete spelling|alternative form|archaic) of ',
 (lower(d.lemma)=lower(sqlc.arg(token))) DESC,(d.lemma=sqlc.arg(token)) DESC,
 jsonb_array_length(d.entries) DESC NULLS LAST,d.lemma LIMIT 1;

-- name: InsertStudioWord :one
INSERT INTO words (lemma,ipa,pos,poses,article,senses,examples,variants,source)
VALUES ($1,$2,$3,$4,$5,$6,'[]','[]','promoted')
ON CONFLICT (lemma) DO NOTHING RETURNING id;

-- name: AddStudioWord :execrows
INSERT INTO deck_words (deck_id,word_id,section,sort_order)
VALUES ($1,$2,'',COALESCE((SELECT max(dw.sort_order) FROM deck_words dw WHERE dw.deck_id=$1),0)+1)
ON CONFLICT (deck_id,word_id) DO NOTHING;

-- name: SaveStudioSentence :exec
INSERT INTO user_favorite_examples (user_id,word_id,nl,en,zh,source_type,source_title,source_url,target_forms)
VALUES ($1,$2,$3,$4,'','studio',$5,$6,jsonb_build_array(sqlc.arg(lemma)::text))
ON CONFLICT (user_id,nl) DO NOTHING;

-- name: StudioSentence :one
SELECT id,nl,source_type,source_title,source_url FROM user_favorite_examples WHERE user_id=$1 AND nl=$2;
