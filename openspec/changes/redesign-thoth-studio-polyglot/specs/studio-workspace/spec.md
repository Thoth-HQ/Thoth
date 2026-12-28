# Studio Workspace Specification

## Purpose

Defines the responsive Polyglot Instrument shell for Thoth Studio at `/studio/` across desktop, compact desktop, and mobile viewports, including navigation, typography, visual guardrails, and authentication entry.

## ADDED Requirements

### Requirement: Responsive multi-viewport Studio shell

Thoth Studio SHALL render a responsive workspace across desktop (`>= 1280px`), compact desktop (`1024px`–`1279px`), and mobile (`< 1024px`) viewports without a narrow-viewport block screen. Desktop MUST present the left icon rail, filterable list rail, primary media pane, and right Inspector; mobile MUST present a single-column flow, a 3-item bottom tab bar (`News`, `Watch`, `Books`), 44px touch targets, and a bottom-sheet Inspector.

#### Scenario: Mobile user opens Studio without a desktop-only gate

- **WHEN** an authenticated learner opens `/studio/` on a `390px` mobile viewport
- **THEN** Studio renders the mobile News list with the bottom `News / Watch / Books` tab bar and allows reading, audio playback, and word inspection without blocking navigation

#### Scenario: Desktop user opens Studio in three-pane layout

- **WHEN** an authenticated learner opens `/studio/` on a `1440px` desktop viewport
- **THEN** Studio renders the icon rail (`News`, `Watch`, `Books`), filterable list rail, primary content pane, and right-hand Inspector

### Requirement: Streamlined three-section navigation

Thoth Studio navigation SHALL contain only `News`, `Watch`, and `Books` sections plus language switching (`EN` / `ZH`) and a `Back to Thoth` link to `/`. Studio MUST NOT display a standalone `Vocabulary` navigation tab or page.

#### Scenario: Navigation omits standalone Vocabulary tab

- **WHEN** a learner views the Studio icon rail on desktop or bottom tab bar on mobile
- **THEN** only `News`, `Watch`, and `Books` sections are shown and vocabulary review remains accessible via `Back to Thoth`

### Requirement: Polyglot Instrument typography and full-ink readability

Dutch reading headlines, article prose, book chapters, and transcript lines SHALL use an upright serif typeface (`20pt` desktop body, `18pt` mobile body) with full-ink contrast (`#111317`) across all paragraphs. Unselected sentences and paragraphs MUST NOT be dimmed or italicized. UI labels MUST follow bilingual `en`/`zh` copy rules with no concatenated middle-dot metadata strings (`xxx · xxx`); middle dots are permitted only inside Dutch syllable breaks.

#### Scenario: Unselected paragraphs remain at full ink contrast

- **WHEN** a learner selects a word or plays sentence audio in a multi-paragraph Dutch article
- **THEN** the active sentence receives a subtle background highlight while all surrounding unselected paragraphs remain at full `#111317` text contrast

#### Scenario: Breadcrumbs and metadata avoid middle-dot concatenation

- **WHEN** Studio renders article, episode, or book chapter breadcrumbs
- **THEN** segments are separated by slashes or spacing rather than middle dots, reserving `·` exclusively for Dutch syllable divisions

### Requirement: Studio authentication entry screen

Unauthenticated visits to `/studio/` SHALL render a dedicated Studio Login view without exposing protected user data. On desktop, Login MUST present a split layout with a Dutch language-learning motto and interactive word gloss on the left and the sign-in form plus `Back to Thoth` link on the right; on mobile, Login MUST stack the compact motto above the sign-in form.

#### Scenario: Unauthenticated desktop visitor sees split Login view

- **WHEN** an unauthenticated user navigates to `/studio/` on desktop
- **THEN** Studio displays the Dutch motto with highlighted word gloss on the left, the sign-in form and `Back to Thoth` link on the right, and no bottom-left section links

#### Scenario: Unauthenticated mobile visitor sees stacked Login view

- **WHEN** an unauthenticated user navigates to `/studio/` on a `390px` viewport
- **THEN** Studio displays the compact Dutch motto above the full-width email/password form and `Back to Thoth` link
