\timing on
\echo '=== DATASET COUNTS ==='
SELECT 'users' AS table_name, count(*) FROM users
UNION ALL SELECT 'words', count(*) FROM words
UNION ALL SELECT 'corpus_sentences', count(*) FROM corpus_sentences
UNION ALL SELECT 'user_progress', count(*) FROM user_progress;

\echo ''
\echo '=== TABLE & INDEX SIZES (user_progress / corpus_sentences) ==='
SELECT
  relname AS object_name,
  pg_size_pretty(pg_relation_size(c.oid)) AS size_pretty,
  pg_relation_size(c.oid) AS size_bytes
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND relname IN (
    'user_progress', 'idx_progress_user_due',
    'corpus_sentences', 'idx_corpus_nl_tsv', 'idx_corpus_nl_trgm'
  )
ORDER BY relname;

\echo ''
\echo '=== EXPLAIN 1: SearchCorpusFTS (corpus.sql:16-24) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, nl, en, register, word_count
FROM corpus_sentences
WHERE nl_tsv @@ to_tsquery('dutch', 'opbellen | opgebeld | bel')
  AND register = 'spoken'
ORDER BY CASE WHEN nl ~* '\mopbellen\M' THEN 0 ELSE 1 END,
         quality_score DESC, word_count ASC, id ASC
LIMIT 11 OFFSET 0;

\echo ''
\echo '=== EXPLAIN 2: SearchCorpusTrigram (corpus.sql:27-35) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, nl, en, register, word_count
FROM corpus_sentences
WHERE nl ILIKE '%op de trein%' ESCAPE '\'
ORDER BY CASE WHEN nl ~* '\mop de trein\M' THEN 0 ELSE 1 END,
         quality_score DESC, word_count ASC, id ASC
LIMIT 11 OFFSET 0;
