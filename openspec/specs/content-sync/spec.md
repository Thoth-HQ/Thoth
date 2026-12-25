# Content Sync Specification

## Purpose

Defines read-side offline deck packs (static public packs and authenticated private deck packs), user-partitioned browser IndexedDB caching, and monotonic `sync_seq` progress pull synchronization.

> **As-Is Baseline (`b6db191`)**: Read-side caching and incremental progress pulls only. Offline write outbox, cold-start offline write queues, and `POST /api/sync/batch` are **not implemented** (deferred per ADR-0005); all study mutations require network connectivity.

## Requirements

### Requirement: Deck pack manifest and versioned pack distribution

`GET /api/packs/manifest` SHALL return metadata and `content_version` hashes for accessible public and private decks. Public static packs SHALL be served immutably via `/packs/*` (with `manifest.json` non-cached), while `GET /api/decks/{id}/pack` SHALL serve authenticated deck packs (including private decks owned by the user) with `ETag` / `If-None-Match` conditional `304 Not Modified` support.

#### Scenario: Unchanged deck pack returns 304 Not Modified

- **WHEN** a client requests `GET /api/decks/{id}/pack` with an `If-None-Match` ETag matching the deck's current `content_version`
- **THEN** the system returns HTTP `304 Not Modified` with an empty body

#### Scenario: User cannot fetch another user's private deck pack

- **WHEN** User B requests `GET /api/decks/{id}/pack` for a private deck owned by User A
- **THEN** the system returns HTTP `404 Not Found`

### Requirement: Monotonic incremental progress pull

`GET /api/sync/pull?since_seq={n}&limit={m}` SHALL return `user_progress` updates for the authenticated user with `sync_seq > since_seq` ordered by `sync_seq ASC`, enabling clients to refresh local read caches without full reloads.

#### Scenario: Incremental pull returns only newer progress for the caller

- **WHEN** an authenticated user calls `GET /api/sync/pull?since_seq=100`
- **THEN** the system returns only that user's progress entries with `sync_seq > 100` in ascending `sync_seq` order

### Requirement: User-partitioned client IndexedDB pack store and logout cleanup

The frontend `packStore` (`thoth-local-v1` IndexedDB) SHALL partition cached deck packs and progress snapshots by `userId` and clear user-scoped local caches on logout or account switch to prevent cross-account data exposure on shared devices.

#### Scenario: Switching accounts isolates local pack caches

- **WHEN** User A logs out and User B logs in on the same browser
- **THEN** User A's cached private packs and progress snapshots are inaccessible to User B

### Requirement: Online-only study mutations (As-Is boundary)

Study mutations (`POST /api/learn/graduate`, `POST /api/review/submit`, `POST /api/practice/sprint/finish`) SHALL require an active server connection. Local pack reads and local Learn queue construction MAY run from cached packs, falling back to server endpoints when cached data is missing or stale.

#### Scenario: Local study falls back to API when pack is unavailable

- **WHEN** a user starts a Learn or Review session before the active deck pack is cached locally
- **THEN** the client fetches the session from the backend API without blocking study
