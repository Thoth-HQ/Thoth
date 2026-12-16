import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
from zipfile import BadZipFile, ZipFile

if __package__:
    from . import import_corpus as corpus
else:
    import import_corpus as corpus


NL = "We wachten op de volgende trein."
EN = "We are waiting for the next train."
OTHER = "Ik drink graag een kop koffie."
TRANSLATION = "I like a cup of coffee."


class CleaningTests(unittest.TestCase):
    def test_clean(self):
        for prefix in ("-", "–"):
            self.assertEqual(corpus.clean(f" [music] {prefix}  <i>Ik</i> zie (laughs) ’t cafe\u0301. "),
                             "Ik zie 't café.")
        self.assertEqual(corpus.clean("Tom &amp; ik<br/>gaan\tnaar huis."), "Tom & ik gaan naar huis.")

    def test_reject_noise_in_either_language(self):
        for noise in ("SUBTITLES  by Jo", "Ondertiteling", "www.test.nl", "https://test.nl",
                      "ftp://test.nl", "example.org", "[http]", "\x00"):
            for nl, en in ((noise + " " + NL, EN), (NL, EN + " " + noise)):
                with self.subTest(nl=nl, en=en):
                    self.assertIsNone(corpus.prepare(dict(nl=nl, en=en), "tatoeba"))
        for nl, en in ((NL.upper(), EN), (NL, EN.upper()), (NL, NL.lower()), (None, EN), (NL, 42)):
            with self.subTest(nl=nl, en=en):
                self.assertIsNone(corpus.prepare(dict(nl=nl, en=en), "tatoeba"))

    def test_size_and_ratio_boundaries(self):
        for size, length, valid in (
            (14, 15, False), (15, 10, True), (15, 9, False), (180, 220, True),
            (181, 220, False), (180, 221, False), (40, 18, True), (40, 17, False),
            (40, 88, True), (40, 89, False),
        ):
            with self.subTest(size=size, length=length):
                row = corpus.prepare(dict(nl="a b c " + "d" * (size - 6), en="e" * length), "dgt")
                self.assertEqual(row is not None, valid)

    def test_word_count_boundaries_after_cleaning(self):
        for count, valid in ((3, False), (4, True), (24, True), (25, False)):
            nl = "- [music] " + "woord " * count
            row = corpus.prepare(dict(nl=nl, en="word " * count), "curated")
            self.assertEqual(row is not None, valid)
            if valid:
                self.assertEqual(row.word_count, count)

    def test_registers_and_scores(self):
        record = dict(nl=NL, en=EN)
        for source, register in (("tatoeba", "neutral"), ("opensubtitles", "spoken"), ("dgt", "formal"),
                                 ("europarl", "formal"), ("curated", "neutral")):
            row = corpus.prepare(record, source)
            self.assertEqual(row.register, register)
            self.assertTrue(0 <= row.quality_score <= 100)
            self.assertEqual(row, corpus.prepare(record, source))
        self.assertIsNone(corpus.prepare(dict(record, source="unknown"), "curated"))
        self.assertEqual(corpus.prepare(dict(record, register="all"), "dgt").register, "formal")
        high = corpus.score(NL, EN, 10, "curated")
        for low in (corpus.score(NL, EN, 24, "curated"), corpus.score(NL, EN[:-1], 10, "curated"),
                    corpus.score(NL, EN.upper(), 10, "curated"), corpus.score(NL, EN, 10, "opensubtitles")):
            self.assertLess(low, high)


class InputTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def write(self, name, content):
        path = self.root / name
        path.write_text(content, encoding="utf-8")
        return path

    def archive(self):
        path = self.root / "sample.zip"
        with ZipFile(path, "w") as archive:
            archive.writestr("README", "metadata")
            archive.writestr("folder/b.en-nl.en", TRANSLATION)
            archive.writestr("folder/a.en-nl.nl", NL)
            archive.writestr("folder/b.en-nl.nl", OTHER)
            archive.writestr("folder/a.en-nl.en", EN)
        return path

    def test_zip_pairs_by_name(self):
        self.assertEqual(list(corpus.read_records(self.archive())),
                         [dict(nl=NL, en=EN), dict(nl=OTHER, en=TRANSLATION)])

    def test_directory_prefix_and_either_language_path(self):
        nl = self.write("sample.en-nl.nl", "\ufeff" + NL + "\n\n" + OTHER)
        en = self.write("sample.en-nl.en", EN + "\n\n" + TRANSLATION)
        for path in (self.root, nl.with_suffix(""), nl, en):
            with self.subTest(path=path):
                rows = corpus.collect([("dgt", path)], 10)
                self.assertEqual([(r.nl, r.en) for r in rows], [(NL, EN), (OTHER, TRANSLATION)])

    def test_missing_and_misaligned_files_fail(self):
        self.write("sample.nl", NL)
        with self.assertRaises(ValueError):
            list(corpus.read_records(self.root))
        self.write("sample.en", EN + "\n" + TRANSLATION)
        with self.assertRaises(ValueError):
            list(corpus.read_records(self.root))

    def test_explicit_pair_keeps_better_translation_after_limit(self):
        nl = self.write("dutch.nl", f"{NL}\n{OTHER}\n{NL}\n")
        en = self.write("english.en", f"{EN[:-1]}\n{TRANSLATION}\n{EN}\n")
        out = self.root / "result.jsonl"
        with redirect_stdout(io.StringIO()):
            corpus.main(["--europarl", str(nl), str(en), "--max-per-source", "1",
                         "--output-jsonl", str(out), "--dry-run"])
        self.assertEqual(json.loads(out.read_text(encoding="utf-8")),
                         corpus.prepare(dict(nl=NL, en=EN), "europarl")._asdict())

    def test_best_normalized_duplicate_across_sources_in_either_order(self):
        tsv = self.write("pairs.tsv", f"nl\ten\n- {NL}\t{EN[:-1]}\n")
        data = dict(nl=f"<i>{NL}</i>", en=EN, source="curated", register="spoken")
        jsonl = self.write("pairs.jsonl", "\n" + json.dumps(data))
        inputs = [("opensubtitles", tsv), ("tatoeba", jsonl)]
        for order in (inputs, reversed(inputs)):
            self.assertEqual(corpus.collect(order, 10), [corpus.prepare(data, "curated")])

    def test_dry_run_limit_per_source_and_jsonl_round_trip(self):
        tsv = self.write("pairs.tsv", f"bad\tbad\n{NL}\t{EN}\n{OTHER}\t{TRANSLATION}\n")
        mixed = self.write("mixed.jsonl", "\n".join(map(json.dumps, [
            dict(nl=OTHER, en=TRANSLATION, source="dgt"),
            dict(nl=NL, en=EN, source="dgt"),
            dict(nl="Ik kom morgen bij je langs.", en="I will visit you tomorrow.", register="formal"),
        ])))
        out = self.root / "out" / "rows.jsonl"
        with (patch.object(corpus, "connect") as connect, patch.object(corpus, "urlopen") as download,
              redirect_stdout(io.StringIO()) as output):
            corpus.main(["--opensubtitles", str(tsv), "--curated", str(mixed), "--dry-run",
                         "--max-per-source", "1", "--output-jsonl", str(out)])
        connect.assert_not_called()
        download.assert_not_called()
        self.assertIn("corpus_sentences=3", output.getvalue())
        records = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([(r["source"], r["register"]) for r in records],
                         [("opensubtitles", "spoken"), ("dgt", "formal"), ("curated", "formal")])
        self.assertEqual(records, [r._asdict() for r in corpus.collect([("tatoeba", out)], 10)])

    def test_download_is_opt_in_atomic_and_validated(self):
        target = self.root / "raw" / "en-nl.txt.zip"
        data = self.archive().read_bytes()
        with (patch.object(corpus, "TATOEBA_PATH", target), redirect_stdout(io.StringIO()),
              patch.object(corpus, "urlopen", return_value=io.BytesIO(data)) as download):
            corpus.main(["--download-tatoeba", "--dry-run"])
            download.assert_called_once()
        with patch.object(corpus, "urlopen", return_value=io.BytesIO(b"truncated")):
            with self.assertRaises(BadZipFile):
                corpus.download_tatoeba(target)
        self.assertEqual(target.read_bytes(), data)
        self.assertEqual(list(target.parent.iterdir()), [target])


@unittest.skipUnless(os.getenv("DATABASE_URL"), "requires disposable PostgreSQL with DATABASE_URL")
class PostgresTests(unittest.TestCase):
    def test_load_preserves_id_and_skips_identical_rows(self):
        row = corpus.prepare(dict(nl=NL, en=EN), "tatoeba")
        with corpus.connect(os.environ["DATABASE_URL"]) as db:
            # 会话临时表隔离测试数据和自增序列，提交后保留以验证重复导入。
            db.execute("""
                CREATE TEMP TABLE corpus_sentences (
                    LIKE public.corpus_sentences INCLUDING CONSTRAINTS INCLUDING GENERATED INCLUDING INDEXES
                )
            """)
            db.execute("ALTER TABLE corpus_sentences ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY")
            self.assertEqual(corpus.load(db, [row]), 1)
            db.commit()
            query = "SELECT id, en, register, nl_tsv = to_tsvector('dutch', nl) FROM corpus_sentences"
            initial = db.execute(query).fetchall()
            self.assertEqual(initial, [(1, EN, "neutral", True)])
            self.assertEqual(corpus.load(db, [row]), 0)
            db.commit()
            self.assertEqual(db.execute(query).fetchall(), initial)
            changed = row._replace(en="We're waiting for the next train.", register="spoken")
            self.assertEqual(corpus.load(db, [changed]), 1)
            self.assertEqual(db.execute(query).fetchall(), [(1, changed.en, "spoken", True)])


if __name__ == "__main__":
    unittest.main()
