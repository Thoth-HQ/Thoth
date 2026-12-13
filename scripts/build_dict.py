import argparse
import gzip
import json
import os
import shutil
import unicodedata
from pathlib import Path
from urllib.request import urlopen

import psycopg
from dotenv import load_dotenv
from psycopg.types.json import Jsonb

from import_anki import DATA, ROOT

URL = "https://kaikki.org/dictionary/Dutch/kaikki.org-dictionary-Dutch.jsonl.gz"
DUMP = DATA / "raw" / URL.split("/")[-1]
LOOKUPS = ["liepen", "huizen", "kinderen", "opgebeld", "gewerkt"]


def connect():
    load_dotenv(ROOT / ".env")
    options = {"port": os.environ["POSTGRES_PORT"]} if os.getenv("POSTGRES_PORT") else {}
    try:
        return psycopg.connect(os.environ["DATABASE_URL"], **options)
    except psycopg.Error:
        raise SystemExit("PostgreSQL connection failed") from None


def download(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".part")
    with urlopen(URL, timeout=90) as response, temp.open("wb") as out:
        shutil.copyfileobj(response, out)
    with gzip.open(temp) as stream:
        json.loads(stream.readline())
        while stream.read(1024 * 1024):
            pass
    temp.replace(path)


def normalize(text):
    return unicodedata.normalize("NFC", text.strip()).replace("’", "'")


def read_dump(path):
    entries, forms = {}, set()
    reader = gzip.open if path.suffix == ".gz" else open
    with reader(path, "rt", encoding="utf-8") as stream:
        for record in map(json.loads, stream):
            if record.get("lang_code", "nl") != "nl":
                continue
            lemma = normalize(record["word"])
            pos = record["pos"]
            group = entries.setdefault(lemma, {})
            entry = group.setdefault(pos, dict(pos=pos, article=None, ipa=None, senses=[]))
            if not entry["ipa"]:
                entry["ipa"] = next((s["ipa"] for s in record.get("sounds", []) if s.get("ipa")), None)
            genders = set(record.get("tags", []))
            for sense in record.get("senses", []):
                genders.update(sense.get("tags", []))
                gloss = " ".join(sense.get("glosses", [])).strip()
                if gloss and gloss not in entry["senses"] and len(entry["senses"]) < 5:
                    entry["senses"].append(gloss)
            if pos == "noun":
                articles = set((entry["article"] or "").split("/"))
                if genders & {"masculine", "feminine", "common-gender", "common"}:
                    articles.add("de")
                if "neuter" in genders:
                    articles.add("het")
                entry["article"] = "/".join(sorted(articles - {""})) or None
            variants = [record["word"]]
            for item in record.get("forms", []):
                if not {"table-tags", "inflection-template", "canonical", "class"}.intersection(item.get("tags", [])):
                    variants.append(item["form"])
            for raw in variants:
                form = normalize(raw)
                if form and form not in {"-", "—", "–", "?"}:
                    forms.update((v, lemma) for v in (raw.strip(), form, form.lower()))
    return entries, forms


def load(db, entries, forms):
    db.execute("CREATE TEMP TABLE entry_stage (LIKE dict_entries) ON COMMIT DROP")
    db.execute("CREATE TEMP TABLE form_stage (LIKE dict_forms) ON COMMIT DROP")
    with db.cursor().copy("COPY entry_stage FROM STDIN") as copy:
        for lemma, group in entries.items():
            items = list(group.values())
            primary = next((e for e in items if e["senses"]), items[0])
            ipa = next((e["ipa"] for e in items if e["ipa"]), None)
            article = group.get("noun", {}).get("article")
            meaning = next(iter(primary["senses"]), None)
            copy.write_row((lemma, ipa, primary["pos"], article, meaning, Jsonb(items)))
    with db.cursor().copy("COPY form_stage FROM STDIN") as copy:
        for pair in forms:
            copy.write_row(pair)
    db.execute("""
        INSERT INTO dict_entries SELECT * FROM entry_stage
        ON CONFLICT (lemma) DO UPDATE SET
          ipa = excluded.ipa, pos = excluded.pos, article = excluded.article,
          en_meaning = excluded.en_meaning, entries = excluded.entries
        WHERE dict_entries IS DISTINCT FROM excluded
    """)
    db.execute("INSERT INTO dict_forms SELECT * FROM form_stage ON CONFLICT DO NOTHING")


def lookups(db):
    return db.execute("""
        SELECT DISTINCT ON (n) form, lemma, entries
        FROM unnest(%s::text[]) WITH ORDINALITY AS q(form, n)
        JOIN dict_forms USING (form) JOIN dict_entries USING (lemma)
        ORDER BY n, lemma = form, lemma <> lower(lemma), jsonb_array_length(entries) DESC,
                 length(lemma), lemma
    """, (LOOKUPS,)).fetchall()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, default=DUMP)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    if args.download and not args.input.exists():
        download(args.input)
    entries, forms = read_dump(args.input)
    with connect() as db:
        load(db, entries, forms)
        counts = db.execute("SELECT (SELECT count(*) FROM dict_entries), count(*) FROM dict_forms").fetchone()
        print("dict_entries=%d dict_forms=%d" % counts)
        for form, lemma, items in lookups(db):
            print(form, "->", lemma, ", ".join(e["pos"] for e in items))


if __name__ == "__main__":
    main()
