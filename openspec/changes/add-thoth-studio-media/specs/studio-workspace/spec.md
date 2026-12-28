# Studio Workspace Specification

## Purpose

Defines the isolated desktop Thoth Studio frontend mounted at `/studio/`, reverse-proxy and PWA routing boundaries, shared authentication and bilingual language state, and narrow-viewport gating.

## ADDED Requirements

### Requirement: Isolated same-origin `/studio/` routing and PWA exclusion

The system SHALL serve Thoth Studio as a standalone static web bundle at `/studio/` without bundling Studio assets into the main PWA precache. The main PWA Service Worker MUST exclude `/studio` and `/studio/*` from navigation fallback so visiting `/studio/` loads Studio rather than the mobile SPA.

#### Scenario: Navigating to `/studio/` bypasses the main PWA Service Worker

- **WHEN** an authenticated desktop user with an installed Thoth PWA navigates to `/studio/` or `/studio/watch`
- **THEN** the reverse proxy serves the Studio bundle with SPA fallback to `/studio/index.html` and the main PWA Service Worker does not intercept the navigation

#### Scenario: Main PWA asset bundle excludes Studio code

- **WHEN** the production frontend and Studio bundles are built
- **THEN** no Studio routes, views, or Studio-only dependencies are emitted into the main PWA precache manifest

### Requirement: Shared authentication and bilingual UI preferences

Thoth Studio SHALL reuse the main app's Bearer JWT session and `user_preferences.language` (`en` default, `zh` Simplified Chinese) with per-field English fallback. Unauthenticated requests to `/studio/` MUST redirect or prompt login without exposing protected data.

#### Scenario: Authenticated user enters Studio without re-authenticating

- **WHEN** a user signed into Thoth opens `/studio/` in the same origin
- **THEN** Studio reuses the existing JWT session and renders navigation and controls in the user's configured language (`en` or `zh`)

#### Scenario: Unauthenticated visitor opens `/studio/`

- **WHEN** an unauthenticated client opens `/studio/`
- **THEN** Studio prompts authentication or redirects to login and renders no user-owned media progress or vocabulary highlights

### Requirement: Desktop viewport guard and minimalist UI guardrails

Thoth Studio SHALL target viewports `>= 1024px` with a three-pane layout (navigation/list, primary media pane, right-hand Inspector) and minimalist bilingual copy free of middle-dot metadata strings or internal terminology. Viewports narrower than `1024px` MUST show a desktop-recommended notice with a direct link back to `/`.

#### Scenario: Narrow viewport displays desktop notice

- **WHEN** a user opens `/studio/` on a viewport narrower than `1024px`
- **THEN** Studio renders a concise notice recommending a desktop screen along with a link back to `/`

#### Scenario: Desktop viewport renders three-pane shell

- **WHEN** an authenticated user opens `/studio/` on a viewport `>= 1024px`
- **THEN** Studio renders the top section bar (`News`, `Watch`), left filterable item list, center media pane, and right Word/Sentence Inspector
