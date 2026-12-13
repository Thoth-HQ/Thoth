import argparse
import json
import os
import re
import time
from pathlib import Path
from typing import Annotated, Literal

from dotenv import load_dotenv
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from build_dict import connect
from import_anki import DECKS, ROOT, STAGED

SAMPLE = ROOT / "scripts/sample_lemmas.json"
CLEANED = STAGED / "anki_cleaned.jsonl"
OUTPUT = STAGED / "words_enriched.jsonl"
Article = Literal["de", "het", "de/het"]
Text = Annotated[str, Field(min_length=1)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)


class Verb(Model):
    is_separable: bool
    auxiliary: Literal["hebben", "zijn", "hebben/zijn"]
    present_sg: Text
    past_sg: Text
    past_pl: Text
    past_participle: Text


class Sense(Model):
    pos: Text
    nl: Text
    en: Text
    article: Article | None
    is_reflexive: bool


class Sentence(Model):
    nl: Text
    target_forms: list[Text] = Field(min_length=1)
    en: Text

    @model_validator(mode="after")
    def check_targets(self):
        for form in self.target_forms:
            if not re.search(rf"(?<!\w){re.escape(form)}(?!\w)", self.nl, re.I):
                raise ValueError("Target missing from sentence")
        return self


class Example(Sentence):
    id: int = Field(gt=0)
    audio_url: Annotated[str, Field(pattern=r"^/audio/examples/[a-z0-9-]+_\d+\.mp3$")] | None


class Collocation(Model):
    phrase: Text
    en: Text


class Derivative(Model):
    word: Text
    pos: Text
    en: Text


class Synonym(Derivative):
    nuance: Text


class Part(Model):
    piece: Text
    type: Text
    meaning: Text


class Morphology(Model):
    parts: list[Part] = Field(min_length=1)
    summary: Text


class Content(Model):
    syllables: Text
    ipa: Text
    pos: Text
    poses: list[Text] = Field(min_length=1)
    article: Article | None
    plural: Text | None
    conjugations: Verb | None
    senses: list[Sense] = Field(min_length=1)
    examples: list[Sentence] = Field(min_length=2)
    collocations: list[Collocation] = Field(min_length=1)
    derivatives: list[Derivative] = Field(min_length=1)
    morphology: Morphology
    synonyms: list[Synonym] = Field(min_length=1)


class Word(Content):
    lemma: Text
    variants: list[Text]
    is_reflexive: bool
    examples: list[Example] = Field(min_length=2)

    def verify(self, source):
        poses = set(self.poses)
        if self.lemma != source["lemma"] or self.variants != source["variants"]:
            raise ValueError("Source mismatch")
        if self.pos not in poses or poses != {s.pos for s in self.senses} or poses != set(source["poses"]):
            raise ValueError("Missing part of speech")
        for sense in self.senses:
            if (sense.article and sense.pos != "noun") or (sense.is_reflexive and sense.pos != "verb"):
                raise ValueError("Misplaced sense grammar")
        if ("verb" in poses) != bool(self.conjugations):
            raise ValueError("Invalid conjugations")
        if "noun" in poses:
            if not self.article or not self.plural or self.article != source["article"]:
                raise ValueError("Invalid noun grammar")
        elif self.article or self.plural:
            raise ValueError("Unexpected noun grammar")
        required = {d["is_reflexive"] for d in source["definitions"] if "verb" in d["poses"]}
        actual = {s.is_reflexive for s in self.senses if s.pos == "verb"}
        if self.is_reflexive != source["is_reflexive"] or not required <= actual:
            raise ValueError("Missing reflexive sense")
        if not set(source["seed_collocations"]) <= {c.phrase for c in self.collocations}:
            raise ValueError("Missing seed phrase")
        sentences = {e.nl: e.en for e in self.examples}
        if len(sentences) != len(self.examples) or any(
            sentences.get(e["nl"]) != e["en"] for e in source["examples"]
        ):
            raise ValueError("Missing or repeated source sentence")
        if [e.id for e in self.examples] != list(range(1, len(self.examples) + 1)):
            raise ValueError("Invalid example IDs")
        if re.search(r"[\u3400-\u9fff]", self.model_dump_json()):
            raise ValueError("Unexpected language")
        return self


PROMPT = """Create one accurate Dutch learner dictionary entry for B1-B2. Dutch and English only.
Use exactly the supplied lowercase POS names and cover every POS, definition and core sense.
Give short Dutch definitions and English glosses. Use middle dots for syllables and standard
Netherlands Dutch IPA. Keep the supplied article exactly. For nouns give a full plural or
'uncountable' if there is none. For other words use null article and plural. Give conjugations
for every verb, including noun+verb entries, using the ik form for present and past singular.
Use null conjugations otherwise. Keep article on noun senses only and reflexive flags on
reflexive verb senses only. Include both reflexive and ordinary senses if supplied.
Copy all source examples verbatim, then add natural pairs until there are at least two.
Use actual whole surface words in target_forms, including both parts of split verbs in order.
Include a split example for separable verbs. Include each seed phrase exactly in collocations.
Give at least one real derivative or related compound and one synonym or near equivalent
with its usage distinction. Use English for all explanations, morphology and nuances.
Avoid invented etymologies. Input:
"""


def client_for_env():
    from google import genai
    from google.genai import types

    key = os.environ["LLM_API_KEY"]
    provider = os.environ["LLM_PROVIDER"].lower()
    model = os.environ["LLM_MODEL"]
    if provider == "openai":
        import openai

        base_url = os.getenv("LLM_BASE_URL") or None
        client = openai.OpenAI(api_key=key, base_url=base_url, max_retries=0)
        schema = json.dumps(Content.model_json_schema(), ensure_ascii=False)

        def generate(prompt):
            if base_url and "deepseek" in base_url.lower():
                response = client.chat.completions.create(
                    model=model,
                    messages=[
                        {"role": "system", "content": f"Return only one valid JSON object strictly matching this JSON Schema, with no extra keys and explicit null for nullable fields: {schema}"},
                        {"role": "user", "content": prompt},
                    ],
                    response_format={"type": "json_object"},
                )
                return response.choices[0].message.content
            response = client.chat.completions.parse(
                model=model, messages=[{"role": "user", "content": prompt}], response_format=Content)
            return response.choices[0].message.content
    else:
        if provider in ("vertex", "vertex_express"):
            client = genai.Client(vertexai=True, api_key=key)
        elif provider == "gemini":
            client = genai.Client(api_key=key)
        else:
            raise ValueError("Unsupported provider")

        def generate(prompt):
            config = types.GenerateContentConfig(response_mime_type="application/json", response_json_schema=Content.model_json_schema(),
                                                 http_options=types.HttpOptions(
                                                     retry_options=types.HttpRetryOptions(attempts=1)))
            return client.models.generate_content(model=model, contents=prompt, config=config).text
    return generate


def enrich(source, generate):
    fields = ("lemma", "variants", "article", "poses", "definitions", "examples", "seed_collocations")
    prompt = PROMPT + json.dumps({k: source[k] for k in fields}, ensure_ascii=False)
    content = Content.model_validate_json(generate(prompt))
    data = content.model_dump()
    for i, example in enumerate(data["examples"], 1):
        example.update(id=i, audio_url=None)
    return Word(**data, lemma=source["lemma"], variants=source["variants"],
                is_reflexive=source["is_reflexive"]).verify(source)


def upsert(words, sources):
    with connect() as db:
        deck_ids = {}
        for slug, name in DECKS.items():
            deck_ids[slug] = db.execute("""
                INSERT INTO decks (slug, name) VALUES (%s, %s)
                ON CONFLICT (slug) DO UPDATE SET name = excluded.name, is_public = TRUE
                RETURNING id
            """, (slug, name)).fetchone()[0]
        for word in words:
            data = word.model_dump()
            params = {k: Jsonb(v) if isinstance(v, (list, dict)) else v for k, v in data.items()}
            word_id = db.execute("""
                INSERT INTO words (lemma, variants, is_reflexive, syllables, ipa, pos, poses, article,
                    plural, conjugations, senses, examples, collocations, derivatives, morphology, synonyms)
                VALUES (%(lemma)s, %(variants)s, %(is_reflexive)s, %(syllables)s, %(ipa)s, %(pos)s,
                    %(poses)s, %(article)s, %(plural)s, %(conjugations)s, %(senses)s, %(examples)s,
                    %(collocations)s, %(derivatives)s, %(morphology)s, %(synonyms)s)
                ON CONFLICT (lemma) DO UPDATE SET
                    variants = excluded.variants, is_reflexive = excluded.is_reflexive,
                    syllables = excluded.syllables, ipa = excluded.ipa, pos = excluded.pos,
                    poses = excluded.poses, article = excluded.article, plural = excluded.plural,
                    conjugations = excluded.conjugations, senses = excluded.senses,
                    examples = CASE WHEN (SELECT jsonb_agg(e - 'audio_url') FROM jsonb_array_elements(words.examples) e)
                                      = (SELECT jsonb_agg(e - 'audio_url') FROM jsonb_array_elements(excluded.examples) e)
                                    THEN words.examples
                                    ELSE excluded.examples END,
                    collocations = excluded.collocations, derivatives = excluded.derivatives,
                    morphology = excluded.morphology, synonyms = excluded.synonyms
                RETURNING id
            """, params).fetchone()[0]
            for slug, rank in sources[word.lemma]["deck_ranks"].items():
                db.execute("""
                    INSERT INTO deck_words (deck_id, word_id, sort_order) VALUES (%s, %s, %s)
                    ON CONFLICT (deck_id, word_id) DO UPDATE SET sort_order = excluded.sort_order
                """, (deck_ids[slug], word_id, rank))


def read_cache(path, sources):
    words = {}
    if path.exists():
        for line in path.read_text().splitlines():
            try:
                word = Word.model_validate_json(line)
                words[word.lemma] = word.verify(sources[word.lemma])
            except (KeyError, ValueError):
                continue
    return words


def write_lines(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    with temp.open("w", encoding="utf-8") as out:
        for row in rows:
            print(json.dumps(row, ensure_ascii=False), file=out)
    temp.replace(path)


def main():
    load_dotenv(ROOT / ".env")
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=20, choices=range(1, 21))
    parser.add_argument("--sample", type=Path, default=SAMPLE)
    parser.add_argument("--input", type=Path, default=CLEANED)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--failures", type=Path, default=STAGED / "enrich_failures.jsonl")
    parser.add_argument("--db-upsert", action=argparse.BooleanOptionalAction, default=True)
    args = parser.parse_args()
    lemmas = json.loads(args.sample.read_text())["lemmas"]
    if len(lemmas) != 20 or len(set(lemmas)) != 20 or lemmas != json.loads(SAMPLE.read_text())["lemmas"]:
        parser.error("Expected the fixed 20-lemma sample")
    with args.input.open() as stream:
        sources = {w["lemma"]: w for w in map(json.loads, stream) if w["lemma"] in lemmas}
    if set(lemmas) != sources.keys():
        parser.error("Sample incomplete in input")
    cache = read_cache(args.output, sources)
    selected = lemmas[:args.limit]
    pending = [lemma for lemma in selected if lemma not in cache]
    failures = []
    if pending:
        generate = client_for_env()
        for i, lemma in enumerate(pending):
            for attempt in range(3):
                try:
                    word = enrich(sources[lemma], generate)
                except Exception as exc:
                    code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
                    if code in (400, 401, 403, 404):
                        failures.append(dict(lemma=lemma, error=type(exc).__name__, status=code))
                        failures.extend(dict(lemma=l, error="Skipped", status=code) for l in pending[i+1:])
                        break
                    if attempt < 2:
                        time.sleep(2 ** attempt)
                        continue
                    error = type(exc).__name__
                    if isinstance(exc, ValidationError):
                        error += " " + str([e["loc"] for e in exc.errors()])
                    failures.append(dict(lemma=lemma, error=error))
                else:
                    cache[lemma] = word
                    write_lines(args.output, (w.model_dump() for w in cache.values()))
                    break
            if failures and failures[-1].get("status"):
                break
    write_lines(args.failures, failures)
    words = [cache[l] for l in selected if l in cache]
    if args.db_upsert:
        upsert(words, sources)
    print(f"validated={len(words)} cached={len(selected)-len(pending)} failures={len(failures)}")
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
