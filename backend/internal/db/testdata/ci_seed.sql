BEGIN;

INSERT INTO decks (slug, name, description, is_public) VALUES
  ('dutch-core', 'Core', 'Basic vocabulary', true),
  ('dutch-general', 'General', 'Everyday Dutch', true),
  ('dutch-newspapers', 'Newspapers', 'News and reporting', true),
  ('dutch-fiction', 'Fiction', 'Literary Dutch', true),
  ('dutch-web', 'Web', 'Online communication', true),
  ('dutch-spoken', 'Spoken', 'Conversation', true)
ON CONFLICT DO NOTHING;

INSERT INTO words (lemma, pos, poses, article, plural, conjugations, senses, examples, audio_word_url) VALUES
  ('eten', 'verb', '["verb","noun"]', 'het', 'uncountable',
   '{"is_separable":false,"auxiliary":"hebben","present_sg":"eet","past_sg":"at","past_pl":"aten","past_participle":"gegeten"}',
   '[{"pos":"verb","nl":"voedsel innemen","en":"to eat","article":null,"is_reflexive":false},
     {"pos":"noun","nl":"voedsel","en":"food","article":"het","is_reflexive":false}]',
   '[]', '/audio/words/eten.mp3'),
  ('leven', 'verb', '["verb","noun"]', 'het', 'levens',
   '{"is_separable":false,"auxiliary":"hebben","present_sg":"leeft","past_sg":"leefde","past_pl":"leefden","past_participle":"geleefd"}',
   '[{"pos":"verb","nl":"in leven zijn","en":"to live","article":null,"is_reflexive":false},
     {"pos":"noun","nl":"tijd tussen geboorte en dood","en":"life","article":"het","is_reflexive":false}]',
   '[]', '/audio/words/leven.mp3'),
  ('wagen', 'noun', '["noun","verb"]', 'de', 'wagens',
   '{"is_separable":false,"auxiliary":"hebben","present_sg":"waagt","past_sg":"waagde","past_pl":"waagden","past_participle":"gewaagd"}',
   '[{"pos":"noun","nl":"voertuig op wielen","en":"wagon","article":"de","is_reflexive":false},
     {"pos":"verb","nl":"een risico nemen","en":"to risk","article":null,"is_reflexive":false}]',
   '[]', '/audio/words/wagen.mp3'),
  ('fiets', 'noun', '["noun"]', 'de', 'fietsen', NULL,
   '[{"pos":"noun","nl":"tweewieler met trappers","en":"bicycle","article":"de","is_reflexive":false}]',
   '[]', '/audio/words/fiets.mp3'),
  ('opbellen', 'verb', '["verb"]', NULL, NULL,
   '{"is_separable":true,"auxiliary":"hebben","present_sg":"belt op","past_sg":"belde op","past_pl":"belden op","past_participle":"opgebeld"}',
   '[{"pos":"verb","nl":"telefonisch contact opnemen","en":"to phone","article":null,"is_reflexive":false}]',
   '[]', '/audio/words/opbellen.mp3'),
  ('uitspraak', 'noun', '["noun"]', 'de', 'uitspraken', NULL,
   '[{"pos":"noun","nl":"manier van uitspreken","en":"pronunciation","article":"de","is_reflexive":false}]',
   '[]', '/audio/words/uitspraak.mp3')
ON CONFLICT DO NOTHING;

INSERT INTO deck_words (deck_id, word_id, sort_order)
SELECT d.id, w.id, link.sort_order
FROM (VALUES
  ('dutch-core', 'eten', 1),
  ('dutch-core', 'leven', 2),
  ('dutch-core', 'fiets', 3),
  ('dutch-general', 'eten', 1),
  ('dutch-general', 'uitspraak', 2),
  ('dutch-newspapers', 'wagen', 1),
  ('dutch-fiction', 'wagen', 1),
  ('dutch-fiction', 'opbellen', 2),
  ('dutch-web', 'uitspraak', 1),
  ('dutch-spoken', 'opbellen', 1)
) AS link(slug, lemma, sort_order)
JOIN decks d ON d.slug = link.slug
JOIN words w ON w.lemma = link.lemma
ON CONFLICT DO NOTHING;

WITH dictionary(lemma, ipa, pos, article, meaning, pos2, article2, meaning2) AS (VALUES
  ('lopen', 'ˈloːpə(n)', 'verb', NULL, 'to walk', 'noun', 'het', 'walking'),
  ('liepen', 'ˈlipə(n)', 'verb', NULL, 'inflection of lopen: plural past indicative', NULL, NULL, NULL),
  ('loopen', 'ˈloːpə(n)', 'verb', NULL, 'obsolete spelling of lopen (“to walk”)', NULL, NULL, NULL),
  ('huis', 'ɦœy̯s', 'noun', 'het', 'house', 'verb', NULL, 'to reside'),
  ('huizen', 'ˈɦœy̯zə(n)', 'verb', NULL, 'to dwell', 'noun', NULL, 'houses'),
  ('Huizen', 'ˈɦœy̯zə(n)', 'name', NULL, 'a town in North Holland', NULL, NULL, NULL),
  ('kind', 'kɪnt', 'noun', 'het', 'child', NULL, NULL, NULL),
  ('opbellen', 'ˈɔpbɛlə(n)', 'verb', NULL, 'to phone', NULL, NULL, NULL),
  ('werken', 'ˈʋɛrkə(n)', 'verb', NULL, 'to work', 'noun', 'het', 'working'),
  ('fiets', 'fits', 'noun', 'de', 'bicycle', 'verb', NULL, 'to cycle'),
  ('eten', 'ˈeːtə(n)', 'verb', NULL, 'to eat', 'noun', 'het', 'food'),
  ('wagen', 'ˈʋaːɣə(n)', 'noun', 'de', 'wagon', 'verb', NULL, 'to risk'),
  ('''t', 'ət', 'article', NULL, 'the', 'pron', NULL, 'it'),
  ('''s', 's', 'article', NULL, 'of the', 'adv', NULL, 'once'),
  ('o.a.', NULL, 'adv', NULL, 'among others', NULL, NULL, NULL),
  ('a.u.b.', NULL, 'adv', NULL, 'please', NULL, NULL, NULL)
)
INSERT INTO dict_entries (lemma, ipa, pos, article, en_meaning, entries)
SELECT lemma, ipa, pos, article, meaning,
       (SELECT jsonb_agg(jsonb_build_object('pos', p, 'article', a, 'ipa', ipa,
                                           'senses', jsonb_build_array(gloss)) ORDER BY n)
        FROM (VALUES (1, pos, article, meaning), (2, pos2, article2, meaning2)) AS senses(n, p, a, gloss)
        WHERE p IS NOT NULL)
FROM dictionary
ON CONFLICT DO NOTHING;

INSERT INTO dict_forms (form, lemma) VALUES
  ('liepen', 'lopen'), ('liepen', 'liepen'), ('liepen', 'loopen'), ('lopen', 'lopen'),
  ('huis', 'huis'), ('huizen', 'huis'), ('huizen', 'huizen'), ('huizen', 'Huizen'),
  ('kinderen', 'kind'), ('opgebeld', 'opbellen'), ('gewerkt', 'werken'),
  ('fiets', 'fiets'), ('eten', 'eten'), ('wagen', 'wagen'),
  ('''t', '''t'), ('''s', '''s'), ('o.a.', 'o.a.'), ('a.u.b.', 'a.u.b.')
ON CONFLICT DO NOTHING;

-- TestPhase1Preserved 校验迁移前后 20 个词条与 138944 个词典条目的行数和内容摘要。
INSERT INTO words (lemma, pos, poses, article, plural, senses, examples)
SELECT 'testwoord' || n, 'noun', '["noun"]', 'het', 'testwoorden',
       jsonb_build_array(jsonb_build_object('pos', 'noun', 'article', 'het', 'is_reflexive', false,
                                           'nl', 'testwoord ' || n, 'en', 'test word ' || n)), '[]'
FROM generate_series(1, 20 - (SELECT count(*) FROM words)) AS n
ON CONFLICT DO NOTHING;

INSERT INTO dict_entries (lemma, pos, article, en_meaning, entries)
SELECT 'testlemma' || n, 'noun', 'het', 'test lemma',
       '[{"pos":"noun","article":"het","ipa":null,"senses":["test lemma"]}]'
FROM generate_series(1, 138944 - (SELECT count(*) FROM dict_entries)) AS n
ON CONFLICT DO NOTHING;

COMMIT;
