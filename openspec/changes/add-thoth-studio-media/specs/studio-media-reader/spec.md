# Studio Media Reader Specification

## Purpose

Defines the shared NOS News and *NOS Journaal in Makkelijke Taal* catalog, periodic backend feed sync, SSRF-safe URL fetching, bounded in-memory content caching, user reading/watching progress, vocabulary highlighting, and interactive reading and listening behavior.

## ADDED Requirements

### Requirement: Shared media catalog listing and filtering

`GET /api/studio/items` SHALL return paginated public catalog items from `studio_media_items` joined with the authenticated caller's `user_studio_progress`. Callers MUST be able to filter by `source` (`nos_news` or `nos_mt`), `channel`, `month` (`YYYY-MM`), `status` (`all`, `unread`, `in_progress`, `done`), and title search `q`. Invalid filter values MUST return HTTP `400 Bad Request`.

#### Scenario: Filtering unread NOS News by channel and month

- **WHEN** an authenticated user calls `GET /api/studio/items?source=nos_news&channel=binnenland&month=2026-12&status=unread`
- **THEN** the system returns matching `nos_news` items for that channel and month where the caller has no `done` progress row, ordered newest first with cursor metadata

#### Scenario: Invalid source parameter rejected

- **WHEN** an authenticated user calls `GET /api/studio/items?source=unknown`
- **THEN** the system returns HTTP `400 Bad Request`

### Requirement: Built-in low-frequency periodic feed sync

The backend SHALL run an internal low-frequency feed sync worker (default every 6 hours and once on startup when enabled) that fetches public NOS News RSS/feeds and *NOS Journaal in Makkelijke Taal* listings outside database transactions and idempotently upserts metadata into `studio_media_items` keyed by `(source, external_id)`. Upstream failures MUST be logged and retried on the next cycle without crashing the server.

#### Scenario: Periodic sync upserts new items without duplicating existing entries

- **WHEN** the 6-hour feed sync runs and encounters both previously ingested and newly published NOS items
- **THEN** existing `(source, external_id)` rows are updated idempotently and new items are inserted without interrupting HTTP serving

#### Scenario: Upstream feed outage degrades gracefully

- **WHEN** an upstream NOS or YouTube feed request times out or returns a non-2xx status during periodic sync
- **THEN** the worker logs the failure, leaves existing catalog rows intact, and continues serving cached/stored items

### Requirement: On-demand media content fetching with bounded LRU cache

`GET /api/studio/items/{id}/content` SHALL return structured article paragraphs for `nos_news` or `youtube_id` plus timed subtitle cues for `nos_mt`. Upstream fetches MUST execute outside database transactions, deduplicate concurrent misses via `singleflight`, and store results in a bounded in-process LRU cache (default 256 entries / 16 MiB, 24-hour TTL). If captions are unavailable for a `nos_mt` episode, the endpoint MUST still succeed with `transcript_available: false`.

#### Scenario: Repeated content reads hit the bounded LRU cache

- **WHEN** two users request `GET /api/studio/items/{id}/content` within the 24-hour TTL
- **THEN** the backend fetches upstream once and serves the second request from the in-memory LRU cache without an external HTTP call

#### Scenario: Unavailable captions return graceful fallback state

- **WHEN** a user opens a `nos_mt` episode whose upstream captions cannot be retrieved
- **THEN** `GET /api/studio/items/{id}/content` returns HTTP `200` with `youtube_id`, `transcript_available: false`, and an empty `cues` list so the client can offer manual `.vtt`/`.srt` paste

### Requirement: SSRF-safe manual NOS URL fetch

`POST /api/studio/fetch-url` SHALL accept an `https://` URL on the allowlisted `nos.nl` domain, verify that resolved IP addresses are public (blocking loopback, link-local, and private CIDRs), enforce a 10-second timeout and 2 MiB response body cap outside any database transaction, idempotently upsert the item into `studio_media_items`, and return structured article paragraphs. Non-allowlisted URLs or private targets MUST return HTTP `400 Bad Request`.

#### Scenario: Valid NOS article URL is fetched and indexed

- **WHEN** a non-demo user submits a valid `https://nos.nl/artikel/...` URL to `POST /api/studio/fetch-url`
- **THEN** the backend validates the host and resolved IP, fetches and parses the article outside a transaction, upserts its metadata, and returns HTTP `200` with the item and paragraphs

#### Scenario: Non-HTTPS, disallowed host, or private IP is rejected

- **WHEN** a user submits `http://nos.nl/...`, `https://example.com/...`, or a URL resolving to a private/loopback IP
- **THEN** the backend rejects the request with HTTP `400 Bad Request` without issuing an external fetch to the private address

### Requirement: Per-user reading and watching progress

`PUT /api/studio/items/{id}/progress` SHALL upsert the caller's `user_studio_progress` (`status` in `unread` | `in_progress` | `done`, `progress_sec >= 0`, `scroll_ratio` in `[0, 1]`) strictly scoped to the JWT-derived `user_id`. Updating progress for a nonexistent item MUST return HTTP `404 Not Found`.

#### Scenario: User updates progress independently of other users

- **WHEN** User A marks media item 42 as `done` via `PUT /api/studio/items/42/progress`
- **THEN** User A sees item 42 as `done` while User B still sees item 42 as `unread`

### Requirement: Vocabulary highlight projection and interactive reader controls

`GET /api/studio/vocab-highlights` SHALL return a compact map of caller `user_progress` lemmas where `status = 'learned'`, `lapses >= 2`, or `is_favorite = true`. Hovering words MUST NOT open blocking popups unless `Hover gloss` is enabled; clicking a word MUST select both the word and its enclosing Dutch sentence in the Inspector, while margin/`Alt+Click`, drag selection, and keyboard shortcuts (`J`/`K`/`A`/`S`/`Space`) operate without conflict.

#### Scenario: Clicking a word selects both word and sentence context

- **WHEN** a learner clicks an inflected Dutch word in a NOS article
- **THEN** the reader highlights the word and softly highlights its containing sentence, queries `GET /api/lookup`, and populates the Inspector with lemma details, pronunciation controls, deck promotion, and sentence actions

#### Scenario: Drag selection does not trigger single-word lookup

- **WHEN** a learner drags across a multi-word Dutch phrase in the reader
- **THEN** the reader displays the excerpt action bar (`Save excerpt`, `Speak`) without triggering a single-word click lookup
