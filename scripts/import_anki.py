import html
import json
import re
import sqlite3
import unicodedata
from collections import defaultdict
from contextlib import closing
from itertools import zip_longest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
STAGED = DATA / "staged"
APKG = DATA / "raw/A_Frequency_Dictionary_of_Dutch.apkg"
DECKS = {f"dutch-{name.lower()}": name for name in
         ("Core", "General", "Newspapers", "Fiction", "Web", "Spoken")}
POS = dict(noun="noun", verb="verb", adj="adjective", adv="adverb", art="article",
           num="numeral", pron="pronoun", prep="preposition", conj="conjunction",
           interj="interjection")
EMPTY_POS = {"alstublieft": "interjection", "cc": "abbreviation", "o.a.": "abbreviation"}
LABEL = re.compile(r"^(?:\d+|[a-z])\)\s*", re.I)
COLLOCATION = re.compile(r"^<b>(.*?)</b>(\.?)\s*:\s*", re.I)


def clean(value):
    text = html.unescape(re.sub(r"<[^>]*>", "", value))
    return unicodedata.normalize("NFC", " ".join(text.split()))


def sentences(field):
    for line in re.split(r"<br\s*/?>|(?<=\s)(?=[2-9]\)\s)", field, flags=re.I):
        line = LABEL.sub("", line.strip())
        match = COLLOCATION.match(line)
        phrase = clean("".join(match.groups())) if match else ""
        yield phrase, LABEL.sub("", clean(COLLOCATION.sub("", line)))


def article(text):
    return "/".join(a for a in ("de", "het") if re.search(rf"\b{a}\b", text)) or None


def parse_note(tags, fields):
    rank, word, pos, definition, nl, en, freq, audio = fields.split("\x1f")
    word = clean(word)
    lemma, *variants = [part.strip() for part in word.replace("(zich)", "").split(",")]
    pos = clean(pos)
    poses = [POS[p] for p in re.findall(r"\b[a-z]+\b", pos) if p in POS]
    ranks = {}
    for pair in clean(rank).split("|"):
        deck, number = pair.strip().split("_")
        ranks["dutch-" + deck.lower()] = int(number)
    slugs = {"dutch-" + tag.split("::")[-1].lower() for tag in tags.split()}
    if slugs != ranks.keys() or not slugs <= DECKS.keys():
        raise ValueError(f"Invalid decks for {lemma}")
    examples, seeds = [], []
    for (phrase, dutch), (_, english) in zip_longest(sentences(nl), sentences(en), fillvalue=("", "")):
        if phrase:
            seeds.append(phrase)
        if examples and english[:1].islower():
            previous = examples[-1]
            split = re.search(r"(?<=[.!?]) ([A-Z][^.!?]*)$", previous["en"])
            if split:
                english = split[1] + " " + english
                previous["en"] = previous["en"][:split.start()]
        examples.append({"nl": dutch, "en": english})
    return dict(lemma=lemma, variants=variants, poses=poses or [EMPTY_POS[lemma]],
                source_pos=pos, article=article(pos), plural_only=pos == "noun, pl",
                is_reflexive="(zich)" in word, definition=clean(definition), freq=clean(freq),
                examples=examples, seed_collocations=seeds, deck_ranks=ranks,
                audio_files=re.findall(r"\[sound:([^\]]+)\]", clean(audio)))


def merge(notes):
    def unique(key):
        return list(dict.fromkeys(item for note in notes for item in note[key]))

    ranks = {}
    for note in notes:
        for deck, rank in note["deck_ranks"].items():
            ranks[deck] = min(rank, ranks.get(deck, rank))
    lemma = min((n["lemma"] for n in notes), key=lambda s: s != s.lower())
    return dict(lemma=lemma, variants=unique("variants"), poses=unique("poses"),
                article=article(" ".join(n["article"] or "" for n in notes)),
                plural_only=all(n["plural_only"] for n in notes),
                is_reflexive=any(n["is_reflexive"] for n in notes),
                definitions=[{k: n[k] for k in ("definition", "poses", "source_pos", "article",
                                                "plural_only", "is_reflexive", "freq")} for n in notes],
                examples=[e for n in notes for e in n["examples"]],
                seed_collocations=unique("seed_collocations"),
                audio_files=unique("audio_files"), deck_ranks=ranks)


def main():
    grouped = defaultdict(list)
    with ZipFile(APKG) as archive, closing(sqlite3.connect(":memory:")) as db:
        media = set(json.loads(archive.read("media")).values())
        db.deserialize(archive.read("collection.anki21"))
        for tags, fields in db.execute("SELECT tags, flds FROM notes ORDER BY id"):
            note = parse_note(tags, fields)
            grouped[note["lemma"].lower()].append(note)
    words = [merge(notes) for notes in grouped.values()]
    stats = dict(notes=sum(map(len, grouped.values())), lemmas=len(words),
                 homographs=sum(len(notes) > 1 for notes in grouped.values()),
                 unmatched=sum(not e["nl"] or not e["en"] for w in words for e in w["examples"]),
                 missing_audio=sum(media.isdisjoint(w["audio_files"]) for w in words),
                 decks={slug: sum(slug in w["deck_ranks"] for w in words) for slug in DECKS})
    STAGED.mkdir(parents=True, exist_ok=True)
    with (STAGED / "anki_cleaned.jsonl").open("w", encoding="utf-8") as out:
        for word in words:
            print(json.dumps(word, ensure_ascii=False), file=out)
    (STAGED / "deck_stats.json").write_text(json.dumps(stats, indent=2) + "\n")
    print(json.dumps(stats))


if __name__ == "__main__":
    main()
