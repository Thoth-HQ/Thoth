import argparse
import hashlib
import json
import os
import re
import tempfile
from datetime import UTC, datetime
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def output_path(directory, name):
    path = directory / name
    if path.resolve().parent != directory or path.is_symlink():
        raise ValueError(f"Unsafe output path: {name}")
    return path


def write_atomic(path, data):
    temp = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    try:
        with temp:
            temp.write(data)
            temp.flush()
            os.fchmod(temp.fileno(), 0o644)
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)


def build_pack(conn, deck):
    rows = conn.execute("""
        SELECT w.id, w.lemma, w.syllables, w.variants, w.is_reflexive, w.ipa,
               COALESCE(w.pos, '') AS pos, w.poses, w.article, w.plural,
               w.conjugations, w.senses, w.examples, w.collocations, w.derivatives,
               w.morphology, w.synonyms, w.audio_word_url, dw.section
        FROM deck_words dw JOIN words w ON w.id = dw.word_id
        WHERE dw.deck_id = %s
        ORDER BY dw.sort_order ASC, w.id ASC
    """, (deck["deck_id"],))
    sections = {}
    words = []
    for word in rows:
        section = word.pop("section")
        if section:
            sections[str(word["id"])] = section
        for field in ("variants", "poses"):
            if word[field] is None:
                word[field] = []
            if not isinstance(word[field], list) or not all(isinstance(s, str) for s in word[field]):
                raise ValueError(f"Invalid {field} for word {word['id']}")
        words.append(word)
    return {
        "schema_version": 1, **deck,
        "word_ids": [word["id"] for word in words], "sections": sections, "words": words,
    }


def build_packs(conn, directory, requested):
    conn.execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    identity_row = conn.execute("""
        SELECT encode(sha256(convert_to(jsonb_build_array(
            (SELECT jsonb_agg(jsonb_build_array(id, slug, content_version) ORDER BY id) FROM decks WHERE is_public AND owner_user_id IS NULL),
            (SELECT jsonb_agg(jsonb_build_array(id, lemma) ORDER BY id) FROM words)
        )::text, 'UTF8')), 'hex') AS pack_identity
    """).fetchone()
    pack_identity = identity_row["pack_identity"]
    decks = conn.execute("""
        SELECT id AS deck_id, slug, content_version FROM decks
        WHERE is_public = TRUE AND owner_user_id IS NULL ORDER BY id ASC
    """).fetchall()
    words_by_id = None
    if requested:
        words_by_id = {
            row["id"]: row["lemma"]
            for row in conn.execute("SELECT id, lemma FROM words")
        }
    for deck in decks:
        if not re.fullmatch(r"[a-z0-9-]+", deck["slug"]):
            raise ValueError(f"Invalid public deck slug: {deck['slug']!r}")
    missing = requested.difference(deck["slug"] for deck in decks)
    if missing:
        raise ValueError(f"Unknown public deck(s): {', '.join(sorted(missing))}")

    directory.mkdir(parents=True, exist_ok=True)
    manifest = output_path(directory, "manifest.json")
    packs = []
    for deck in decks:
        name = f"{deck['slug']}.v{deck['content_version']}.json"
        path = output_path(directory, name)
        if not requested or deck["slug"] in requested:
            pack = build_pack(conn, deck)
            data = encode(pack)
            write_atomic(path, data)
        elif not path.is_symlink() and path.is_file():
            data = path.read_bytes()
            pack = json.loads(data)
            words = pack.get("words") if isinstance(pack, dict) else None
            word_ids = pack.get("word_ids") if isinstance(pack, dict) else None
            if (
                not isinstance(pack, dict)
                or pack.get("schema_version") != 1
                or any(pack.get(k) != v for k, v in deck.items())
                or not isinstance(word_ids, list)
                or not isinstance(words, list)
                or word_ids != [w.get("id") if isinstance(w, dict) else None for w in words]
                or any(
                    not isinstance(w, dict)
                    or type(w.get("id")) is not int
                    or words_by_id.get(w["id"]) != w.get("lemma")
                    for w in words
                )
            ):
                continue
        else:
            continue
        packs.append({
            **deck, "word_count": len(pack["word_ids"]), "sha256": hashlib.sha256(data).hexdigest(),
            "bytes": len(data), "path": name,
        })
    conn.commit()
    generated_at = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    write_atomic(manifest, encode({"generated_at": generated_at, "pack_identity": pack_identity, "packs": packs}))
    if not requested:
        active = {pack["path"] for pack in packs}
        for path in directory.iterdir():
            if (path.name not in active and re.fullmatch(r"[a-z0-9-]+\.v[0-9]+\.json", path.name)
                    and not path.is_symlink() and path.is_file()):
                path.unlink()


def main():
    parser = argparse.ArgumentParser(description="Build static JSON packs for public decks.")
    parser.add_argument("--database-url", help="PostgreSQL connection URL (default: DATABASE_URL)")
    parser.add_argument("--output-dir", type=Path, default=Path("data/packs"))
    parser.add_argument("--deck-slug", action="append", default=[],
                        help="Rebuild only this public deck (repeatable). The manifest also includes "
                             "existing packs matching other public decks and their current versions.")
    args = parser.parse_args()
    if args.database_url is None:
        try:
            import dotenv
        except ImportError:
            pass
        else:
            dotenv.load_dotenv()
        args.database_url = os.environ.get("DATABASE_URL")
    if not args.database_url:
        parser.error("Provide --database-url or set DATABASE_URL")
    try:
        with psycopg.connect(args.database_url, autocommit=True, row_factory=dict_row) as conn:
            build_packs(conn, args.output_dir.resolve(), set(args.deck_slug))
    except psycopg.Error as error:
        parser.exit(1, f"PostgreSQL error: {error.diag.message_primary or type(error).__name__}\n")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
