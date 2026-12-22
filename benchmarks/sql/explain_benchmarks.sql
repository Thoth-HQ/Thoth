\timing on
\echo '=== DATASET COUNTS ==='
SELECT 'users' AS table_name, count(*) FROM users
UNION ALL SELECT 'words', count(*) FROM words
UNION ALL SELECT 'corpus_sentences', count(*) FROM corpus_sentences
UNION ALL SELECT 'learning_targets', count(*) FROM learning_targets
UNION ALL SELECT 'practice_attempts', count(*) FROM practice_attempts
UNION ALL SELECT 'user_mistakes', count(*) FROM user_mistakes
UNION ALL SELECT 'user_mistakes_active', count(*) FROM user_mistakes WHERE state IN ('open', 'clearing')
UNION ALL SELECT 'user_progress', count(*) FROM user_progress;

\echo ''
\echo '=== TABLE & INDEX SIZES (user_mistakes / practice_attempts / corpus_sentences) ==='
SELECT
  relname AS object_name,
  pg_size_pretty(pg_relation_size(c.oid)) AS size_pretty,
  pg_relation_size(c.oid) AS size_bytes
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND relname IN (
    'user_mistakes', 'user_mistakes_pkey', 'idx_user_mistakes_active',
    'practice_attempts', 'practice_attempts_pkey', 'idx_practice_attempts_user_target',
    'corpus_sentences', 'idx_corpus_nl_tsv', 'idx_corpus_nl_trgm'
  )
ORDER BY relname;

\echo ''
\echo '=== EXPLAIN 1: CountActiveMistakes (study.sql:534) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM user_mistakes
WHERE user_id = (SELECT id FROM users WHERE email = 'bench001@example.invalid')
  AND state IN ('open', 'clearing');

\echo ''
\echo '=== EXPLAIN 2: ListActiveMistakes LIMIT 10 (study.sql:537-542) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT m.target_id, m.skill, m.state, m.last_error_code, m.last_prompt_hash, m.sample_prompt, m.lapse_count, m.updated_at,
       t.kind AS target_kind, t.target_key, t.word_id, COALESCE(w.lemma, '')::text AS lemma, w.article,
       COALESCE(w.senses->0->>'en', '')::text AS en, w.audio_word_url
FROM user_mistakes m
JOIN learning_targets t ON t.id = m.target_id
LEFT JOIN words w ON w.id = t.word_id
WHERE m.user_id = (SELECT id FROM users WHERE email = 'bench001@example.invalid')
  AND m.state IN ('open', 'clearing')
ORDER BY m.updated_at DESC, m.target_id, m.skill
LIMIT 10;

\echo ''
\echo '=== EXPLAIN 3: SearchCorpusFTS (corpus.sql:16-24) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, nl, en, register, word_count
FROM corpus_sentences
WHERE nl_tsv @@ to_tsquery('dutch', 'opbellen | opgebeld | bel')
  AND register = 'spoken'
ORDER BY CASE WHEN nl ~* '\mopbellen\M' THEN 0 ELSE 1 END,
         quality_score DESC, word_count ASC, id ASC
LIMIT 11 OFFSET 0;

\echo ''
\echo '=== EXPLAIN 4: SearchCorpusTrigram (corpus.sql:27-35) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, nl, en, register, word_count
FROM corpus_sentences
WHERE nl ILIKE '%op de trein%' ESCAPE '\'
ORDER BY CASE WHEN nl ~* '\mop de trein\M' THEN 0 ELSE 1 END,
         quality_score DESC, word_count ASC, id ASC
LIMIT 11 OFFSET 0;

\echo ''
\echo '=== EXPLAIN 5: Full-scan comparison (practice_attempts latest per user/target) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT DISTINCT ON (target_id, skill) target_id, skill, correct
FROM practice_attempts
WHERE user_id = (SELECT id FROM users WHERE email = 'bench001@example.invalid')
ORDER BY target_id, skill, occurred_at DESC;
