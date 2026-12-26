# Dictionary Specification

## Purpose

Defines Dutch word lookup with inflection/plural lemmatization, prefix dictionary search, and on-demand lookup audio resolution with optional Azure Speech TTS caching.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior. Scheduled Phase 5 changes (adding unified on-device Dutch TTS fallback across all words and examples before optional server TTS) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Tap-to-lookup with Dutch lemmatization and curated priority

`GET /api/lookup?word={token}` SHALL normalize the input Dutch token, resolve inflected or plural forms via `dict_forms` → `dict_entries`, and return the lemma, `de`/`het` article, IPA, and multi-POS English definitions. When the resolved lemma exists in the curated public `words` table, the response MUST associate its curated bilingual details and the authenticated user's progress flags.

#### Scenario: Inflected Dutch token resolves to base lemma

- **WHEN** a user taps a conjugated verb or plural noun in an example sentence and calls `GET /api/lookup?word={token}`
- **THEN** the system lemmatizes the token via `dict_forms` and returns the canonical `dict_entries` senses (and curated `words` metadata when available)

#### Scenario: Unknown token returns not found without server error

- **WHEN** a user looks up a token absent from both `words` and `dict_entries`
- **THEN** the system returns HTTP `404 Not Found`

### Requirement: Dictionary prefix search with strict query validation and rate limiting

`GET /api/dictionary/search?q={query}&limit={n}` (rate-limited to 60 requests/minute per user, default `limit = 15`) SHALL perform prefix search across curated `words`, `dict_entries`, and `dict_forms` using case-insensitive prefix indexes. Unknown or duplicate query parameters MUST be rejected with HTTP `400 Bad Request`.

#### Scenario: Prefix search returns matching dictionary entries

- **WHEN** an authenticated user calls `GET /api/dictionary/search?q=hui&limit=10`
- **THEN** the system returns up to 10 normalized matches ordered by relevance

#### Scenario: Unknown query parameter rejected

- **WHEN** a client sends an unknown or repeated query parameter to `GET /api/dictionary/search`
- **THEN** the system returns HTTP `400 Bad Request`

### Requirement: On-demand lookup audio with singleflight caching and Demo protection

`GET /api/tts/lookup?word={text}` (30 req/min/user, up to 300 runes) SHALL return an existing `/audio/words/` URL only when the file exists on disk, or a cached `/audio/lookup/` URL. For non-demo users with `AZURE_SPEECH_KEY` configured, misses SHALL synthesize via Azure Speech outside any DB transaction (deduplicated via singleflight) and cache atomically; without a key, lookup MUST degrade gracefully. Demo sessions MUST only return existing or cached audio and MUST NOT invoke paid synthesis.

#### Scenario: Cached audio avoids external TTS synthesis

- **WHEN** a user requests `GET /api/tts/lookup?word={lemma}` for a lemma with an existing audio file on disk
- **THEN** the system returns the relative `/audio/...` URL immediately without calling Azure Speech

#### Scenario: Demo user never triggers uncached TTS synthesis

- **WHEN** an authenticated Demo user calls `GET /api/tts/lookup?word={lemma}` for a lemma without cached audio
- **THEN** the system does not invoke Azure Speech and returns a graceful unavailable/not-found response

#### Scenario: Missing word audio file on disk falls through to server TTS cache or synthesis

- **WHEN** a word row stores an `audio_word_url` whose file is missing from `AUDIO_DIR` and a user calls `GET /api/tts/lookup?word={lemma}`
- **THEN** the backend skips the missing word file, checks the `/audio/lookup/` cache, and for non-demo users with Azure Speech configured synthesizes and caches the clip outside any database transaction

#### Scenario: Example sentence lookup audio accepts up to 300 runes

- **WHEN** a non-demo user requests `GET /api/tts/lookup?word={sentence}` for a Dutch example sentence up to 300 runes
- **THEN** the endpoint accepts the text, validates against path traversal and control characters, and resolves cached or synthesized audio
