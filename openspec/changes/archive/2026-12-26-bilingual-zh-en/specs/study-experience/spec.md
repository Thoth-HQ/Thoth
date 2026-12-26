# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Minimalist English and Simplified Chinese UI guardrails

All navigation, headings, buttons, and preference rows MUST use concise English (`en`, default) or Simplified Chinese (`zh`) matching the user's `language` preference; Dutch is reserved for target vocabulary, articles, grammar, and examples. UI copy MUST NOT use concatenated `xxx · xxx` metadata (middle dots only in Dutch syllable breaks) or expose internal terms. Route-level views MUST be wrapped in an `ErrorBoundary`.

#### Scenario: Preference rows remain single-row without filler subtitles

- **WHEN** a user opens Preferences on `Me` in either `en` or `zh`
- **THEN** each setting including `Language` / `语言` displays a single concise label and value/toggle without secondary explanatory paragraphs or internal technical terms

#### Scenario: Missing Chinese vocabulary translation falls back to English

- **WHEN** `language` is `zh` and a word sense, example, dictionary entry, or corpus sentence has no `zh` translation
- **THEN** the client renders the English (`en`) text rather than an empty string

## REMOVED Requirements

### Requirement: Minimalist English UI and copy guardrails

**Reason**: Expanded to support both English (`en`) and Simplified Chinese (`zh`) UI copy under the single `language` preference.
**Migration**: Replaced by `Minimalist English and Simplified Chinese UI guardrails`.
