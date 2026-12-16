CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

CREATE TABLE IF NOT EXISTS corpus_sentences (
  id BIGSERIAL PRIMARY KEY,
  nl TEXT NOT NULL UNIQUE,
  en TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('tatoeba', 'opensubtitles', 'europarl', 'dgt', 'curated')),
  register TEXT NOT NULL CHECK (register IN ('spoken', 'formal', 'neutral')),
  word_count SMALLINT NOT NULL CHECK (word_count > 0 AND word_count <= 40),
  quality_score SMALLINT NOT NULL DEFAULT 50 CHECK (quality_score BETWEEN 0 AND 100),
  nl_tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('dutch', nl)) STORED
);

CREATE INDEX IF NOT EXISTS idx_corpus_nl_tsv ON corpus_sentences USING GIN (nl_tsv);
CREATE INDEX IF NOT EXISTS idx_corpus_nl_trgm ON corpus_sentences USING GIN (nl public.gin_trgm_ops);
