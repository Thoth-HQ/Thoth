import argparse
import asyncio
import hashlib
import json
import os
import re
from collections import Counter
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile, ZipFile

import edge_tts
from dotenv import load_dotenv
from mutagen import MutagenError
from mutagen.mp3 import MP3
from psycopg.types.json import Jsonb

from build_dict import connect, lookups
from enrich_words import CLEANED, OUTPUT, SAMPLE, read_cache, write_lines
from import_anki import APKG, DATA, ROOT, STAGED

MANIFEST = STAGED / "audio_manifest.json"


def duration(path):
    try:
        info = MP3(path).info
        return info.length if not info.sketchy and info.length > 0.1 else 0
    except (OSError, MutagenError):
        return 0


def safe_key(lemma):
    if re.fullmatch(r"[a-z0-9-]+", lemma):
        return lemma
    return hashlib.sha256(lemma.encode()).hexdigest()[:20]


async def save_audio(url, text, voice, human, manifest):
    path = DATA / url.lstrip("/")
    path.parent.mkdir(parents=True, exist_ok=True)
    source = "anki_human" if human else "tts_fallback" if "/words/" in url else "edge-tts"
    digest = hashlib.sha256(human or f"{voice}\n{text}".encode()).hexdigest()
    cached = manifest.get(url, {})
    if cached.get("digest") == digest and cached.get("source") == source and duration(path):
        return
    with NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temp = Path(out.name)
    try:
        if human:
            temp.write_bytes(human)
        else:
            await edge_tts.Communicate(text, voice).save(str(temp))
        seconds = duration(temp)
        if not seconds:
            raise ValueError("Invalid MP3")
        temp.chmod(0o644)
        temp.replace(path)
        manifest[url] = dict(source=source, digest=digest, seconds=round(seconds, 3))
    finally:
        temp.unlink(missing_ok=True)


def human_audio(archive, media, filenames):
    for name in filenames:
        if name in media and name.lower().endswith(".mp3"):
            try:
                content = archive.read(media[name])
            except (KeyError, BadZipFile, OSError):
                continue
            if content:
                yield content


async def generate(words, sources, args):
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {}
    failures = []
    limit = asyncio.Semaphore(3)

    async def synthesize(url, text):
        async with limit:
            for attempt in range(3):
                try:
                    await save_audio(url, text, args.voice, None, manifest)
                    return
                except Exception as exc:
                    if attempt == 2:
                        failures.append(dict(url=url, error=type(exc).__name__))
                    else:
                        await asyncio.sleep(2 ** attempt)

    jobs = []
    urls = {}
    with ZipFile(APKG) as archive:
        media = {name: key for key, name in json.loads(archive.read("media")).items()}
        for word in words:
            lemma = word.lemma
            key = safe_key(lemma)
            urls[lemma] = url = f"/audio/words/{key}.mp3"
            files = [] if lemma == args.simulate_missing_audio else sources[lemma]["audio_files"]
            for content in human_audio(archive, media, files):
                try:
                    await save_audio(url, lemma, args.voice, content, manifest)
                    break
                except ValueError:
                    continue
            else:
                jobs.append(synthesize(url, lemma))
            for example in word.examples:
                example.audio_url = f"/audio/examples/{key}_{example.id}.mp3"
                jobs.append(synthesize(example.audio_url, example.nl))
    for job in asyncio.as_completed(jobs):
        await job
        temp = MANIFEST.with_suffix(".tmp")
        temp.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        temp.replace(MANIFEST)
    write_lines(STAGED / "tts_failures.jsonl", failures)
    if failures:
        raise SystemExit(f"audio failures={len(failures)}")
    return urls, manifest


def preview(words, sources, urls, manifest, results):
    stats = json.loads((STAGED / "deck_stats.json").read_text())
    lines = ["# Thoth · Nederlands / English", "", f"{stats['notes']} notes · {stats['lemmas']} lemmas",
             "", "| Deck | Cleaned | Sample |", "|---|---:|---:|"]
    for slug, count in stats["decks"].items():
        total = sum(slug in sources[w.lemma]["deck_ranks"] for w in words)
        lines.append(f"| {slug} | {count} | {total} |")
    for w in words:
        url = urls[w.lemma]
        ranks = sources[w.lemma]["deck_ranks"]
        lines.extend(["", f"## {w.lemma}", "", f"{w.syllables} · {w.ipa} · {', '.join(w.poses)}",
                      "", "Decks · " + ", ".join(f"{slug} #{rank}" for slug, rank in ranks.items()),
                      "", f"{manifest[url]['source']} · [`{url}`](.{url})"])
        if w.variants:
            lines.append("\nVariants · " + ", ".join(w.variants))
        if w.article:
            lines.append(f"\nNoun · {w.article} {w.lemma} · plural {w.plural}")
        if v := w.conjugations:
            lines.extend(["", f"Verb · {'separable' if v.is_separable else 'inseparable'} · {v.auxiliary}",
                          "", "| Present sg | Past sg | Past pl | Participle |", "|---|---|---|---|",
                          f"| {v.present_sg} | {v.past_sg} | {v.past_pl} | {v.past_participle} |"])
        lines.extend(["", "### Senses", ""])
        for sense in w.senses:
            label = " ".join(filter(None, (sense.pos, sense.article, "reflexive" if sense.is_reflexive else "")))
            lines.append(f"- **{label}** · {sense.nl} — {sense.en}")
        lines.extend(["", "### Examples", ""])
        for e in w.examples:
            lines.extend([f"{e.id}. {e.nl} — {e.en}",
                          f"   - target_forms `{json.dumps(e.target_forms, ensure_ascii=False)}`",
                          f"   - [`{e.audio_url}`](.{e.audio_url})"])
        lines.extend(["", "### Collocations", ""])
        lines.extend(f"- {c.phrase} — {c.en}" for c in w.collocations)
        lines.extend(["", "### Derivatives", ""])
        lines.extend(f"- {d.word} ({d.pos}) — {d.en}" for d in w.derivatives)
        lines.extend(["", "### Morphology", ""])
        lines.extend(f"- {p.piece} ({p.type}) — {p.meaning}" for p in w.morphology.parts)
        lines.extend(["", w.morphology.summary, "", "### Synonyms", ""])
        lines.extend(f"- {s.word} ({s.pos}) — {s.en}. {s.nuance}" for s in w.synonyms)
    lines.extend(["", "## Kaikki · Dutch–English", ""])
    for form, lemma, entries in results:
        lines.extend([f"### {form} → {lemma}", ""])
        for entry in entries:
            label = " ".join(filter(None, (entry["pos"], entry["article"], entry["ipa"])))
            lines.append(f"- **{label}** · " + " / ".join(entry["senses"]))
        lines.append("")
    return "\n".join(lines)


def main():
    load_dotenv(ROOT / ".env")
    parser = argparse.ArgumentParser()
    parser.add_argument("--simulate-missing-audio")
    parser.add_argument("--voice", default=os.getenv("TTS_VOICE") or "nl-NL-ColetteNeural")
    parser.add_argument("--preview", type=Path, default=DATA / "sample_preview.md")
    args = parser.parse_args()
    lemmas = json.loads(SAMPLE.read_text())["lemmas"]
    if args.simulate_missing_audio and args.simulate_missing_audio not in lemmas:
        parser.error("Unknown sample lemma")
    with CLEANED.open() as stream:
        sources = {w["lemma"]: w for w in map(json.loads, stream) if w["lemma"] in lemmas}
    cache = read_cache(OUTPUT, sources)
    if set(lemmas) != cache.keys():
        parser.error("Incomplete sample")
    words = [cache[l] for l in lemmas]
    urls, manifest = asyncio.run(generate(words, sources, args))
    with connect() as db:
        for word in words:
            examples = [e.model_dump() for e in word.examples]
            result = db.execute("""
                UPDATE words SET audio_word_url = %s, examples = %s
                WHERE lemma = %s AND (SELECT jsonb_agg(e->'nl') FROM jsonb_array_elements(examples) e) = %s
            """, (urls[word.lemma], Jsonb(examples), word.lemma, Jsonb([e.nl for e in word.examples])))
            if result.rowcount != 1:
                raise SystemExit(f"Database sample mismatch for {word.lemma}")
        results = lookups(db)
    args.preview.parent.mkdir(parents=True, exist_ok=True)
    args.preview.write_text(preview(words, sources, urls, manifest, results), encoding="utf-8")
    counts = Counter(manifest[url]["source"] for url in urls.values())
    print(f"anki_human={counts['anki_human']} tts_fallback={counts['tts_fallback']} "
          f"examples={sum(len(w.examples) for w in words)} failures=0")


if __name__ == "__main__":
    main()
