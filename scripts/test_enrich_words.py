import json
import unittest
from unittest.mock import patch

import enrich_words as enrich


class ChineseTests(unittest.TestCase):
    def test_only_missing_fields(self):
        word = dict(lemma="eten", senses=[dict(en="eat", zh=" ")],
                    examples=[dict(nl="Wij eten.", en="We eat.", zh="我们吃饭。")],
                    morphology=dict(parts=[dict(meaning="eat")], summary="Stem"),
                    synonyms=[dict(en="consume", nuance="Formal")])
        values = ["吃", "食用", "正式用语", "吃", "词干"]
        enrich.translate_missing(word, lambda _: (json.dumps(dict(translations=values)), {}))
        self.assertEqual(word["senses"], [dict(en="eat", zh="吃")])
        self.assertEqual(word["examples"][0]["zh"], "我们吃饭。")
        self.assertEqual(word["morphology"]["summary_zh"], "词干")
        self.assertEqual(word["synonyms"][0]["nuance_zh"], "正式用语")
        enrich.translate_missing(word, lambda _: self.fail("already complete"))

    def test_incomplete_response(self):
        word = dict(lemma="eten", senses=[dict(en="eat")])
        with self.assertRaises(ValueError):
            enrich.translate_missing(word, lambda _: ('{"translations":[]}', {}))
        self.assertNotIn("zh", word["senses"][0])

    @patch.object(enrich, "connect")
    def test_default_cap(self, connect):
        db = connect.return_value.__enter__.return_value
        db.execute.return_value.fetchall.return_value = []
        enrich.backfill_zh(None)
        self.assertEqual(db.execute.call_args.args[1], (20,))
        with self.assertRaises(ValueError):
            enrich.backfill_zh(None, 0)

    def test_postgres_backfill_is_resumable(self):
        import os
        from contextlib import nullcontext
        import psycopg

        with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as db:
            db.execute("""
                CREATE TEMP TABLE words AS SELECT * FROM public.words WITH NO DATA;
                CREATE TEMP TABLE decks (id bigint, content_version int);
                CREATE TEMP TABLE deck_words (word_id bigint, deck_id bigint);
                INSERT INTO decks VALUES (9, 1);
                INSERT INTO deck_words VALUES (42, 9);
                INSERT INTO words(id, lemma, senses, examples) VALUES
                    (42, 'eten', '[{"nl":"voedsel nemen","en":"eat"}]',
                    '[{"nl":"Wij eten.","en":"We eat.","audio_url":"keep"}]')
            """)

            def generate(prompt):
                self.assertIn("Wij eten.", prompt)
                self.assertEqual(db.info.transaction_status, psycopg.pq.TransactionStatus.IDLE)
                return '{"translations":["吃","我们吃饭。"]}', {}

            with patch.object(enrich, "connect", return_value=nullcontext(db)):
                enrich.backfill_zh(generate)
                enrich.backfill_zh(lambda _: self.fail("translated twice"))
            row = db.execute("""
                SELECT id, senses->0->>'en', senses->0->>'zh',
                       examples->0->>'audio_url', examples->0->>'zh' FROM words
            """).fetchone()
            self.assertEqual(row, (42, "eat", "吃", "keep", "我们吃饭。"))
            self.assertEqual(db.execute("SELECT content_version FROM decks").fetchone(), (2,))

    def test_concurrent_backfill_workers_and_failure_manifest(self):
        import tempfile
        import threading
        from contextlib import nullcontext
        from pathlib import Path
        from unittest.mock import MagicMock

        rows = [
            (1, "eten", [{"en": "eat"}], [{"nl": "Wij eten.", "en": "We eat."}], None, None, None, None),
            (2, "water", [{"en": "water"}], [{"nl": "Het water.", "en": "The water."}], None, None, None, None),
            (3, "brood", [{"en": "bread"}], [{"nl": "Het brood.", "en": "The bread."}], None, None, None, None),
        ]
        barrier = threading.Barrier(2, timeout=3)
        updates = []
        updates_lock = threading.Lock()

        def fake_connect():
            db = MagicMock()
            db.execute.return_value.fetchall.return_value = rows
            def record_execute(sql, params=None):
                if "UPDATE words" in sql:
                    with updates_lock:
                        updates.append(params[6])
                return db.execute.return_value
            db.execute.side_effect = record_execute
            return nullcontext(db)

        def generate(prompt):
            if '"lemma": "brood"' in prompt:
                class RateErr(RuntimeError):
                    status_code = 500
                raise RateErr("boom")
            barrier.wait()
            return '{"translations":["译文","例句。"]}', {"input_tokens": 10, "output_tokens": 5}

        with tempfile.TemporaryDirectory() as tmp:
            failures_path = Path(tmp) / "failures.jsonl"
            with patch.object(enrich, "connect", side_effect=fake_connect), \
                 patch("threading.Event.wait", return_value=False):
                translated, failures = enrich.backfill_zh(generate, limit=3, workers=3, failures_path=failures_path)
            self.assertEqual(translated, 2)
            self.assertEqual(sorted(updates), [1, 2])
            self.assertIn("brood", failures)
            saved = [json.loads(line) for line in failures_path.read_text(encoding="utf-8").splitlines()]
            self.assertEqual([item["lemma"] for item in saved], ["brood"])
