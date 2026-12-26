## MODIFIED Requirements

### Requirement: Targeted drill question generation endpoints

The system SHALL expose authenticated endpoints for `/api/practice/{articles,spelling,verbs,cloze}` (cloze: `source=all|sentences`, `limit` 1–50, optional `sentence_id`/`word_id`), plus client-side grammar (`V2`, `Separable Verbs`) and `Audio Walk` drills. Cloze blanks MUST use 0-based Unicode code-point `[start, end)` offsets. Spelling and Audio Walk MUST include items without pre-recorded audio URLs.

#### Scenario: Cloze drill scopes sources strictly to the authenticated user

- **WHEN** User A requests `GET /api/practice/cloze?source=all&limit=10`
- **THEN** only User A's own favorite sentences are eligible; another user's sentences are never returned

#### Scenario: Separable verb without unique sentence-final particle degrades safely

- **WHEN** `BuildClozeBlanks` processes an unmarked separable verb whose particle is ambiguous or not sentence-final
- **THEN** it blanks only the verb stem and sets `degraded_single_blank: true`

#### Scenario: Removed capture cloze parameters return 400

- **WHEN** a client requests `GET /api/practice/cloze?source=captures` or includes a `capture_id` query parameter
- **THEN** the system rejects the request with HTTP `400 Bad Request`

#### Scenario: Spelling and Audio Walk include words and examples without pre-recorded MP3s

- **WHEN** a deck contains words with null or empty `audio_word_url` or examples with null `audio_url`
- **THEN** Spelling (`GET /api/practice/spelling` and local sampling) and Audio Walk include those words and examples instead of filtering them out, relying on the unified Dutch pronunciation fallback chain
