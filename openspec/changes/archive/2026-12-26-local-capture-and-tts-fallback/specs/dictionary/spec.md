## MODIFIED Requirements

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
