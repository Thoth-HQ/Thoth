# Study Experience Specification

## Purpose

Defines the 4-section navigation architecture, legacy route redirects, synced user preferences, iOS Safari PWA viewport and audio-singleton constraints, Workbox caching rules, and minimalist English UI guardrails.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior. Scheduled Phase 5 changes (removing the `Mistakes` entry card and weak-word links, and adding unified on-device Dutch TTS fallback) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Four-section primary navigation and legacy redirects

Authenticated navigation SHALL expose exactly 4 top-level English sections in fixed order: `Home` (`/`), `Practice` (`/practice`), `Library` (`/library`), and `Me` (`/me`), with always-visible single-word English labels on mobile bottom tabs and desktop sidebar. Active full-screen study/drill sessions MUST hide the mobile bottom bar. Legacy authenticated routes MUST redirect cleanly while preserving query strings: `/decks` → `/library` (except `/decks?tab=plan` → `/me`) and `/stats` → `/me`.

#### Scenario: Legacy /decks?tab=plan redirects to /me

- **WHEN** an authenticated user navigates to `/decks?tab=plan`
- **THEN** the router redirects to `/me`

#### Scenario: Legacy /stats preserves query parameters on redirect

- **WHEN** an authenticated user navigates to `/stats?days=30`
- **THEN** the router redirects to `/me?days=30`

### Requirement: Cross-device synced user preferences

`GET /api/preferences` and `PATCH /api/preferences` SHALL persist per-user study display preferences (`auto_play`, `article_colors`, `syllable_breaks`, `review_batch_size`) scoped by JWT `user_id` and sync them across devices.

#### Scenario: Updating preferences persists across sessions

- **WHEN** an authenticated user updates `auto_play` or `syllable_breaks` via `PATCH /api/preferences`
- **THEN** subsequent `GET /api/preferences` requests return the updated values for that user only

### Requirement: iOS Safari PWA viewport, safe areas, and global audio singleton

All full-height layouts MUST use `100dvh` (never `100vh`) with `viewport-fit=cover` and `env(safe-area-inset-top/bottom)` padding. Audio playback MUST reuse a single global `<audio>` element unlocked synchronously on the first user gesture (never instantiating `new Audio()` on word switches), with race cancellation and a visible manual replay control if autoplay is blocked.

#### Scenario: Switching words reuses the single unlocked audio element

- **WHEN** a learner advances to the next word in Learn, Review, or Audio Walk
- **THEN** the player updates `src` on the existing global `<audio>` singleton rather than creating a new `Audio` instance

### Requirement: Workbox PWA caching isolation

The Service Worker configuration MUST enforce `NetworkOnly` (with `no-store`) for `/api/*`, `CacheFirst` (up to 500 entries, 30-day max age, range requests enabled) for `/audio/*`, and exclude `/api`, `/audio`, and `/packs` from SPA navigation fallback so missing media returns `404` instead of `index.html`.

#### Scenario: Missing audio asset does not fall back to SPA HTML

- **WHEN** a browser requests a non-existent `/audio/words/missing.mp3` path
- **THEN** the Service Worker and reverse proxy return HTTP `404` rather than serving `index.html`

### Requirement: Minimalist English UI and copy guardrails

All navigation, headings, buttons, and preference rows MUST use concise English (Dutch is reserved for target vocabulary, articles, grammar, and examples). UI copy MUST NOT use concatenated `xxx · xxx` metadata (middle dots are allowed only in Dutch syllable breaks like `voor·be·rei·ding`) or expose internal terms (e.g., `Europe/Amsterdam`, `Stage 0`, `FSRS`, pack versions, byte sizes). Route-level views MUST be wrapped in an `ErrorBoundary`.

#### Scenario: Preference rows remain single-row without filler subtitles

- **WHEN** a user opens Preferences on `Me`
- **THEN** each setting displays a single concise English label and value/toggle without secondary explanatory paragraphs or internal technical terms
