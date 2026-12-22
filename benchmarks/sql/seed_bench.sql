-- Deterministic Stage 4B benchmark seed (idempotent on a freshly migrated + ci_seed DB).
-- Produces:
--   * 500 words linked into dutch-general
--   * 200 synthetic learner accounts (bench001..bench200@example.invalid)
--   * 100,000 unique Dutch corpus_sentences across spoken/neutral/formal registers
--   * 200 learning_targets, 100,000 practice_attempts, 10,000 user_mistakes (95% resolved/dismissed, 5% active)
--   * Cross-tenant IDOR fixtures owned by bench001 (private deck, capture, word note, favorite sentence)
BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Expand words to 500 Dutch vocabulary items and link all into dutch-general.
INSERT INTO words (lemma, pos, poses, article, plural, senses, examples)
SELECT
  'benchwoord' || LPAD(n::text, 3, '0'),
  CASE WHEN n % 3 = 0 THEN 'verb' ELSE 'noun' END,
  CASE WHEN n % 3 = 0 THEN '["verb"]'::jsonb ELSE '["noun"]'::jsonb END,
  CASE WHEN n % 3 = 0 THEN NULL WHEN n % 2 = 0 THEN 'de' ELSE 'het' END,
  CASE WHEN n % 3 = 0 THEN NULL ELSE 'benchwoorden' || n::text END,
  jsonb_build_array(
    jsonb_build_object(
      'pos', CASE WHEN n % 3 = 0 THEN 'verb' ELSE 'noun' END,
      'article', CASE WHEN n % 3 = 0 THEN NULL WHEN n % 2 = 0 THEN 'de' ELSE 'het' END,
      'is_reflexive', false,
      'nl', 'betekenis ' || n,
      'en', 'bench meaning ' || n
    )
  ),
  jsonb_build_array(
    jsonb_build_object(
      'nl', 'Ik gebruik benchwoord' || LPAD(n::text, 3, '0') || ' vandaag.',
      'en', 'I use bench word ' || n || ' today.',
      'target_forms', jsonb_build_array('benchwoord' || LPAD(n::text, 3, '0'))
    )
  )
FROM generate_series(1, 500) AS n
WHERE (SELECT count(*) FROM words) + n - 1 >= 0
ON CONFLICT (lemma) DO NOTHING;

-- Ensure exactly 500+ words in dutch-general with deterministic sort_order.
INSERT INTO deck_words (deck_id, word_id, sort_order)
SELECT d.id, w.id, ROW_NUMBER() OVER (ORDER BY w.id)
FROM decks d
JOIN LATERAL (
  SELECT id FROM words ORDER BY id LIMIT 500
) w ON TRUE
WHERE d.slug = 'dutch-general'
ON CONFLICT (deck_id, word_id) DO NOTHING;

-- 2. Create 200 synthetic learner accounts (bcrypt hash unused because k6 uses minted HS256 JWTs).
INSERT INTO users (email, password_hash, display_name, role)
SELECT
  'bench' || LPAD(n::text, 3, '0') || '@example.invalid',
  '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy',
  'Bench User ' || n,
  'user'
FROM generate_series(1, 200) AS n
ON CONFLICT (email) DO NOTHING;

-- Activate dutch-general with generous limits so load tests measure throughput rather than 409 quota stops.
INSERT INTO user_deck_settings (user_id, deck_id, daily_new_limit, daily_review_limit, is_active, hide_article_before_answer)
SELECT u.id, d.id, 500, 5000, TRUE, FALSE
FROM users u
JOIN decks d ON d.slug = 'dutch-general'
WHERE u.email LIKE 'bench%@example.invalid'
ON CONFLICT (user_id, deck_id) DO UPDATE
SET is_active = TRUE, daily_new_limit = 500, daily_review_limit = 5000;

-- 3. Generate 100,000 unique realistic Dutch corpus sentences across registers.
-- Uses 4x10x5x5x100 = 100,000 deterministic unique combinations (word_count <= 20).
INSERT INTO corpus_sentences (nl, en, source, register, word_count, quality_score)
SELECT
  CASE WHEN bucket = 0 THEN
    s.subj || ' ' || s.verb_phrase || ' ' || s.obj || ' ' || s.time_phrase || ' (nr. ' || s.seq || ').'
  ELSE
    s.subj || ' ' || s.verb_phrase || ' ' || s.obj || ' ' || s.time_phrase || ' in wijk ' || s.seq || '.'
  END AS nl,
  'Benchmark sentence ' || s.seq || ' for ' || s.obj AS en,
  (ARRAY['tatoeba', 'europarl', 'dgt', 'curated'])[1 + (s.seq % 4)] AS source,
  (ARRAY['spoken', 'neutral', 'formal'])[1 + (s.seq % 3)] AS register,
  (8 + (s.seq % 6))::smallint AS word_count,
  (60 + (s.seq % 40))::smallint AS quality_score
FROM (
  SELECT
    g AS seq,
    (g % 2) AS bucket,
    (ARRAY['Ik', 'Jij', 'Hij', 'Zij', 'Wij', 'U', 'Ze', 'Men', 'De buurman', 'De student'])[1 + (g % 10)] AS subj,
    (ARRAY[
      'wacht op de trein',
      'fiets naar huis',
      'wil morgen opbellen',
      'heeft opgebeld',
      'eet in de keuken',
      'werkt aan de afspraak',
      'loopt langs het huis',
      'praat met de gemeente',
      'leest over het leven',
      'let op de uitspraak'
    ])[1 + ((g / 10) % 10)] AS verb_phrase,
    (ARRAY[
      'bij het station',
      'met de nieuwe fiets',
      'over de wagen',
      'voor het eten',
      'na het werk',
      'tijdens de les',
      'zonder jas',
      'met een vriend',
      'via de telefoon',
      'op het plein'
    ])[1 + ((g / 100) % 10)] AS obj,
    (ARRAY[
      'vandaag',
      'vanavond',
      'morgen vroeg',
      'gisteren',
      'elke dag',
      'in het weekend',
      'deze week',
      'om acht uur',
      'op maandag',
      'later nog'
    ])[1 + ((g / 1000) % 10)] AS time_phrase
  FROM generate_series(1, 100000) AS g
) s
ON CONFLICT (nl) DO NOTHING;

-- 4. Seed 200 learning_targets (word targets for the first 200 words).
INSERT INTO learning_targets (kind, word_id, target_key)
SELECT 'word', w.id, 'word:' || w.lemma
FROM (SELECT id, lemma FROM words ORDER BY id LIMIT 200) w
ON CONFLICT (target_key) DO NOTHING;

-- 5. Seed 100,000 practice_attempts (500 per user across 200 bench users).
WITH bench_users AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn
  FROM users
  WHERE email LIKE 'bench%@example.invalid'
),
bench_targets AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn
  FROM learning_targets
  WHERE kind = 'word'
  ORDER BY id
  LIMIT 200
)
INSERT INTO practice_attempts (
  user_id, operation_key, request_hash, target_id, skill, exercise_type,
  prompt_hash, correct, hint_used, error_code, duration_ms, occurred_at, response
)
SELECT
  u.id,
  'seed-att-' || u.rn || '-' || k,
  md5('seed-att-' || u.rn || '-' || k),
  t.id,
  (ARRAY['article', 'spelling', 'conjugation', 'cloze'])[1 + (k % 4)],
  (ARRAY['choice', 'typing', 'cloze', 'choice'])[1 + (k % 4)],
  md5('prompt-' || t.id || '-' || (k % 5)),
  (k % 4 <> 0),
  FALSE,
  CASE WHEN k % 4 = 0 THEN 'wrong_article' ELSE '' END,
  800 + (k % 2500),
  NOW() - ((k * 7) || ' minutes')::interval,
  '{}'::jsonb
FROM bench_users u
CROSS JOIN generate_series(1, 500) AS k
JOIN bench_targets t ON t.rn = 1 + ((u.rn * 7 + k) % 200)
ON CONFLICT (user_id, operation_key) DO NOTHING;

-- 6. Seed 10,000 user_mistakes (50 per user: 95% resolved/dismissed, 5% active open/clearing).
WITH bench_users AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn
  FROM users
  WHERE email LIKE 'bench%@example.invalid'
),
bench_targets AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn
  FROM learning_targets
  WHERE kind = 'word'
  ORDER BY id
  LIMIT 200
)
INSERT INTO user_mistakes (
  user_id, target_id, skill, state, last_error_code, last_prompt_hash,
  sample_prompt, lapse_count, updated_at
)
SELECT
  u.id,
  t.id,
  'article',
  CASE
    WHEN m <= 2 THEN 'open'
    WHEN m = 3 THEN 'clearing'
    WHEN m % 5 = 0 THEN 'dismissed'
    ELSE 'resolved'
  END,
  CASE WHEN m <= 3 THEN 'wrong_article' ELSE '' END,
  md5('mistake-prompt-' || u.rn || '-' || m),
  jsonb_build_object('lemma', 'bench'),
  1 + (m % 4),
  NOW() - ((m * 13) || ' minutes')::interval
FROM bench_users u
CROSS JOIN generate_series(1, 50) AS m
JOIN bench_targets t ON t.rn = m
ON CONFLICT (user_id, target_id, skill) DO NOTHING;

-- 7. Seed cross-tenant IDOR fixture objects owned by bench001.
DO $$
DECLARE
  victim_id BIGINT;
  first_word_id BIGINT;
  priv_deck_id BIGINT;
BEGIN
  SELECT id INTO victim_id FROM users WHERE email = 'bench001@example.invalid';
  SELECT id INTO first_word_id FROM words ORDER BY id LIMIT 1;

  INSERT INTO decks (slug, name, description, is_public, owner_user_id, series, level, source_type)
  VALUES ('bench-private-victim', 'Victim Private Deck', 'IDOR test deck', FALSE, victim_id, 'custom', 'mixed', 'user')
  ON CONFLICT (slug) DO NOTHING;
  SELECT id INTO priv_deck_id FROM decks WHERE slug = 'bench-private-victim';

  INSERT INTO user_deck_settings (user_id, deck_id, daily_new_limit, daily_review_limit, is_active)
  VALUES (victim_id, priv_deck_id, 20, 100, FALSE)
  ON CONFLICT (user_id, deck_id) DO NOTHING;

  INSERT INTO deck_words (deck_id, word_id, sort_order)
  VALUES (priv_deck_id, first_word_id, 1)
  ON CONFLICT (deck_id, word_id) DO NOTHING;

  IF NOT EXISTS (SELECT 1 FROM user_captures WHERE user_id = victim_id AND image_path = 'aabbccddeeff00112233445566778899.jpg') THEN
    INSERT INTO user_captures (user_id, image_path, category, extracted_text, context, enhanced)
    VALUES (victim_id, 'aabbccddeeff00112233445566778899.jpg', 'document', 'SECRET VICTIM CAPTURE TEXT', 'private note', FALSE);
  END IF;

  INSERT INTO user_word_notes (user_id, word_id, note)
  VALUES (victim_id, first_word_id, 'SECRET VICTIM WORD NOTE')
  ON CONFLICT (user_id, word_id) DO UPDATE SET note = EXCLUDED.note;

  INSERT INTO user_favorite_examples (user_id, word_id, nl, en, source_type)
  VALUES (victim_id, first_word_id, 'Geheime zin van bench001.', 'Secret sentence of bench001.', 'manual')
  ON CONFLICT (user_id, nl) DO NOTHING;
END $$;

ANALYZE;
COMMIT;
