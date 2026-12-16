"""Import local Dutch-English parallel sentences into corpus_sentences."""

import argparse
import csv
import html
import io
import json
import os
import re
import shutil
import tempfile
import unicodedata
from pathlib import Path
from typing import NamedTuple
from urllib.request import urlopen
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
TATOEBA_URL = "https://object.pouta.csc.fi/OPUS-Tatoeba/v2023-04-12/moses/en-nl.txt.zip"
TATOEBA_PATH = ROOT / "data/raw/en-nl.txt.zip"
REGISTERS = {
    "tatoeba": "neutral",
    "opensubtitles": "spoken",
    "europarl": "formal",
    "dgt": "formal",
    "curated": "neutral",
}
SOURCE_WEIGHT = {"curated": 20, "tatoeba": 16, "europarl": 12, "dgt": 12, "opensubtitles": 8}
NOISE = re.compile(r"http|www\.|\w+://|\b[\w-]+\.(?:com|org|net|nl|be|eu)\b|subtitles\s+by|ondertiteling|\x00", re.I)
DIRECTIONS = re.compile(r"\[[^\]]*\]|\([^)]*\)")
TAGS = re.compile(r"<[^>]*>")


class Sentence(NamedTuple):
    nl: str
    en: str
    source: str
    register: str
    word_count: int
    quality_score: int


def clean(text):
    text = html.unescape(text)
    text = re.sub(r"<br\s*/?>", " ", text, flags=re.I)
    text = DIRECTIONS.sub(" ", TAGS.sub("", text))
    text = " ".join(text.split())
    text = re.sub(r"^[-–] +", "", text)
    return unicodedata.normalize("NFC", text).replace("’", "'")


def score(nl, en, count, source):
    length = max(0, 40 - 3 * abs(count - 10))
    punctuation = sum(10 for text in (nl, en) if text.endswith((".", "!", "?"))
                      and not re.search(r"[.!?]{2,}", text))
    letters = [c for c in nl + en if c.isalpha()]
    balance = 20 * sum(c.islower() for c in letters) // max(1, len(letters))
    return length + punctuation + balance + SOURCE_WEIGHT[source]


def prepare(record, default_source):
    nl, en = record.get("nl"), record.get("en")
    if not isinstance(nl, str) or not isinstance(en, str):
        return None
    if NOISE.search(nl) or NOISE.search(en):
        return None
    nl, en = clean(nl), clean(en)
    count = len(nl.split())
    if not (4 <= count <= 24 and 15 <= len(nl) <= 180 and 10 <= len(en) <= 220):
        return None
    if not 0.45 <= len(en) / len(nl) <= 2.2 or nl.lower() == en.lower():
        return None
    if nl.isupper() or en.isupper() or NOISE.search(nl) or NOISE.search(en):
        return None
    source = record.get("source", default_source)
    if not isinstance(source, str) or source not in REGISTERS:
        return None
    register = record.get("register")
    if register not in REGISTERS.values():
        register = REGISTERS[source]
    return Sentence(nl, en, source, register, count, score(nl, en, count, source))


def pair_names(names):
    names = set(names)
    prefixes = sorted({name[:-3] for name in names if name.endswith((".nl", ".en"))})
    if not prefixes:
        raise ValueError("No .nl and .en files found")
    for prefix in prefixes:
        nl, en = prefix + ".nl", prefix + ".en"
        if nl not in names or en not in names:
            raise ValueError(f"Missing language file for {prefix}")
        yield nl, en


def paired(nl, en):
    for left, right in zip(nl, en, strict=True):
        yield {"nl": left, "en": right}


def read_pair(nl, en):
    with nl.open(encoding="utf-8-sig") as left, en.open(encoding="utf-8-sig") as right:
        yield from paired(left, right)


def read_records(path):
    if isinstance(path, tuple):
        yield from read_pair(*path)
    elif path.is_dir():
        for nl, en in pair_names(p.name for p in path.iterdir() if p.is_file()):
            yield from read_pair(path / nl, path / en)
    elif path.suffix.lower() == ".zip":
        with ZipFile(path) as archive:
            for nl, en in pair_names(archive.namelist()):
                with (io.TextIOWrapper(archive.open(nl), encoding="utf-8-sig") as left,
                      io.TextIOWrapper(archive.open(en), encoding="utf-8-sig") as right):
                    yield from paired(left, right)
    elif path.suffix.lower() == ".tsv":
        with path.open(encoding="utf-8-sig", newline="") as stream:
            for fields in csv.reader(stream, delimiter="\t"):
                if len(fields) == 2:
                    yield {"nl": fields[0], "en": fields[1]}
    elif path.suffix.lower() == ".jsonl":
        with path.open(encoding="utf-8-sig") as stream:
            for number, line in enumerate(stream, 1):
                if not line.strip():
                    continue
                try:
                    record = json.loads(line)
                except json.JSONDecodeError as error:
                    raise ValueError(f"{path}:{number}: {error.msg}") from None
                if isinstance(record, dict):
                    yield record
    else:
        prefix = path.with_suffix("") if path.suffix in (".nl", ".en") else path
        yield from read_pair(Path(f"{prefix}.nl"), Path(f"{prefix}.en"))


def collect(inputs, limit):
    seen = {key: set() for key in REGISTERS}
    best = {}
    for source, path in inputs:
        for record in read_records(path):
            # 达到来源上限后仅比较已选荷兰语句子的其他译文。
            origin = record.get("source", source)
            if not isinstance(origin, str) or origin not in seen:
                continue
            keys = seen[origin]
            if len(keys) >= limit:
                nl = record.get("nl")
                if not isinstance(nl, str) or clean(nl) not in keys:
                    continue
            row = prepare(record, source)
            if row is None:
                continue
            keys.add(row.nl)
            if row.nl not in best or row.quality_score > best[row.nl].quality_score:
                best[row.nl] = row
    return list(best.values())


def download_tatoeba(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    out = tempfile.NamedTemporaryFile(dir=path.parent, suffix=".part", delete=False)
    temp = Path(out.name)
    try:
        with out, urlopen(TATOEBA_URL, timeout=90) as response:
            shutil.copyfileobj(response, out)
        with ZipFile(temp) as archive:
            list(pair_names(archive.namelist()))
            if archive.testzip() is not None:
                raise BadZipFile("Corrupt Tatoeba archive")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def connect(url):
    import psycopg

    options = {}
    if not url:
        from dotenv import load_dotenv

        load_dotenv(ROOT / ".env")
        url = os.getenv("DATABASE_URL")
        if not url:
            raise SystemExit("Missing DATABASE_URL or --database-url")
        if os.getenv("POSTGRES_PORT"):
            options["port"] = os.environ["POSTGRES_PORT"]
    try:
        return psycopg.connect(url, **options)
    except psycopg.Error:
        raise SystemExit("PostgreSQL connection failed") from None


def load(db, rows):
    db.execute("""
        CREATE TEMP TABLE corpus_stage (
            nl text, en text, source text, register text, word_count smallint, quality_score smallint
        ) ON COMMIT DROP
    """)
    with db.cursor().copy("""
        COPY corpus_stage (nl, en, source, register, word_count, quality_score) FROM STDIN
    """) as copy:
        for row in rows:
            copy.write_row(row)
    return db.execute("""
        INSERT INTO corpus_sentences (nl, en, source, register, word_count, quality_score)
        SELECT * FROM corpus_stage
        ON CONFLICT (nl) DO UPDATE SET
            en = EXCLUDED.en, source = EXCLUDED.source, register = EXCLUDED.register,
            word_count = EXCLUDED.word_count, quality_score = EXCLUDED.quality_score
        WHERE (corpus_sentences.en, corpus_sentences.source, corpus_sentences.register,
               corpus_sentences.word_count, corpus_sentences.quality_score)
            IS DISTINCT FROM (EXCLUDED.en, EXCLUDED.source, EXCLUDED.register,
                              EXCLUDED.word_count, EXCLUDED.quality_score)
    """).rowcount


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for source in REGISTERS:
        parser.add_argument(f"--{source}", type=Path, metavar="PATH", nargs="+",
                            help="Moses ZIP, directory, prefix, .nl, .en, TSV, JSONL or two files (NL EN)")
    parser.add_argument("--download-tatoeba", action="store_true")
    parser.add_argument("--max-per-source", type=int, default=100000,
                        help="Maximum unique cleaned Dutch sentences per source (default 100000)")
    parser.add_argument("--database-url")
    parser.add_argument("--dry-run", action="store_true", help="Skip database access")
    parser.add_argument("--output-jsonl", type=Path)
    args = parser.parse_args(argv)
    if args.max_per_source <= 0:
        parser.error("--max-per-source must be positive")
    try:
        if args.download_tatoeba:
            download_tatoeba(TATOEBA_PATH)
            args.tatoeba = args.tatoeba or [TATOEBA_PATH]
        inputs = []
        for source in REGISTERS:
            paths = getattr(args, source)
            if not paths:
                continue
            if len(paths) > 2:
                parser.error(f"--{source} accepts one path or a pair of files (NL EN)")
            inputs.append((source, paths[0] if len(paths) == 1 else tuple(paths)))
        if not inputs:
            parser.error("Provide at least one source or --download-tatoeba")
        rows = collect(inputs, args.max_per_source)
        if args.output_jsonl:
            args.output_jsonl.parent.mkdir(parents=True, exist_ok=True)
            with args.output_jsonl.open("w", encoding="utf-8") as out:
                for row in rows:
                    print(json.dumps(row._asdict(), ensure_ascii=False), file=out)
    except (OSError, ValueError, BadZipFile, csv.Error) as error:
        parser.error(str(error))

    if args.dry_run:
        print(f"dry-run corpus_sentences={len(rows)}")
    else:
        with connect(args.database_url) as db:
            changed = load(db, rows)
        print(f"corpus_sentences={len(rows)} changed={changed}")


if __name__ == "__main__":
    main()
