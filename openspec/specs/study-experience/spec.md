# Study Experience Specification

## Purpose

Defines the 4-section navigation architecture, legacy route redirects, synced user preferences, iOS Safari PWA viewport and audio-singleton constraints, Workbox caching rules, and minimalist English/Simplified Chinese UI guardrails.

## Requirements

### Requirement: Four-section primary navigation and legacy redirects

Authenticated navigation SHALL expose 4 top-level sections in fixed order (`Home`/`首页`, `Practice`/`练习`, `Library`/`词库`, `Me`/`我的`), localized to `language` (`en` or `zh`) on mobile tabs and desktop sidebar. Full-screen study/drill sessions MUST hide the mobile bar. Legacy routes MUST redirect with query strings preserved: `/decks` → `/library` (`/decks?tab=plan` → `/me`) and `/stats` → `/me`.

#### Scenario: Legacy /decks?tab=plan redirects to /me

- **WHEN** an authenticated user navigates to `/decks?tab=plan`
- **THEN** the router redirects to `/me`

#### Scenario: Legacy /stats preserves query parameters on redirect

- **WHEN** an authenticated user navigates to `/stats?days=30`
- **THEN** the router redirects to `/me?days=30`

#### Scenario: Navigation labels switch with active language preference

- **WHEN** an authenticated user switches `language` from `en` to `zh`
- **THEN** the four primary navigation labels render as `首页`, `练习`, `词库`, and `我的`

### Requirement: Cross-device synced user preferences

`GET /api/preferences` and `PATCH /api/preferences` SHALL persist per-user study display preferences (`auto_play`, `article_colors`, `syllable_breaks`, `review_batch_size`, `language`) scoped by JWT `user_id` and sync them across devices. `language` MUST default to `en` and accept only `en` or `zh`, returning HTTP `400 Bad Request` for invalid values.

#### Scenario: Updating preferences persists across sessions

- **WHEN** an authenticated user updates `auto_play`, `syllable_breaks`, or `language` via `PATCH /api/preferences`
- **THEN** subsequent `GET /api/preferences` requests return the updated values for that user only

#### Scenario: Invalid language value is rejected

- **WHEN** an authenticated user sends `PATCH /api/preferences` with `language: "fr"`
- **THEN** the system returns HTTP `400 Bad Request` without modifying stored preferences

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

### Requirement: Minimalist English and Simplified Chinese UI guardrails

All navigation, headings, buttons, and preference rows MUST use concise English (`en`, default) or Simplified Chinese (`zh`) matching the user's `language` preference; Dutch is reserved for target vocabulary, articles, grammar, and examples. UI copy MUST NOT use concatenated `xxx · xxx` metadata (middle dots only in Dutch syllable breaks) or expose internal terms. Route-level views MUST be wrapped in an `ErrorBoundary`.

#### Scenario: Preference rows remain single-row without filler subtitles

- **WHEN** a user opens Preferences on `Me` in either `en` or `zh`
- **THEN** each setting including `Language` / `语言` displays a single concise label and value/toggle without secondary explanatory paragraphs or internal technical terms

#### Scenario: Missing Chinese vocabulary translation falls back to English

- **WHEN** `language` is `zh` and a word sense, example, dictionary entry, or corpus sentence has no `zh` translation
- **THEN** the client renders the English (`en`) text rather than an empty string

### Requirement: Unified Dutch-only pronunciation fallback chain

Dutch words and examples across Study, Lookup, Corpus, Library, Notes, Sentences, and drills SHALL expose a play control using strict priority: playable audio file (including load/404 failure) -> device `nl-NL` `SpeechSynthesis` -> device `nl-*` `SpeechSynthesis` -> optional server TTS (`GET /api/tts/lookup`, never paid in Demo) -> unavailable notice. Non-Dutch voices MUST never be used, and active speech MUST cancel on stop, switch, or unmount.

#### Scenario: Missing or 404 audio file falls back to device nl-NL voice before server TTS

- **WHEN** a learner plays a word or example with a null URL or a URL that fails to load (non-autoplay error) on a browser offering an `nl-NL` voice
- **THEN** playback uses the device `nl-NL` voice directly without calling `GET /api/tts/lookup`

#### Scenario: Device with only non-Dutch voices skips SpeechSynthesis and uses optional server TTS

- **WHEN** a learner plays a word or example without a playable audio file on a browser exposing only non-Dutch voices (such as `en-US`)
- **THEN** the player skips `SpeechSynthesis`, requests `GET /api/tts/lookup` (when permitted), and shows `Audio unavailable` if no audio can be returned

#### Scenario: Switching words cancels active SpeechSynthesis immediately

- **WHEN** a learner advances to another word, pauses, or unmounts the view while device `SpeechSynthesis` is speaking
- **THEN** the player cancels the active utterance immediately and prevents stale callbacks from updating playback state

#### Scenario: Autoplay block reports blocked status without routing to SpeechSynthesis

- **WHEN** playing an existing audio file fails with `NotAllowedError`
- **THEN** the player reports `blocked` (`Tap to play audio`) instead of falling back to `SpeechSynthesis` or calling `GET /api/tts/lookup`
