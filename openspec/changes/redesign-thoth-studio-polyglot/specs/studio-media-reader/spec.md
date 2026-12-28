# Studio Media Reader Specification

## Purpose

Defines the Polyglot Instrument interaction contracts for News reading and audio playback, Watch filtering, URL playback, and fullscreen mode, and the POS-aware collapsible Word Inspector.

## ADDED Requirements

### Requirement: News sidebar URL import and reader audio playback

In News, the `Paste URL` trigger SHALL be rendered as a standalone paperclip icon button positioned directly to the right of the `Filter...` input. The reader utility bar SHALL provide a `Play audio` control that highlights and reads aloud starting from the first sentence without rendering synthetic status text or a `Words in this sentence` list. Clicking any Dutch word during active playback MUST pause playback and inspect that word.

#### Scenario: Clicking Play audio starts sentence-level reading

- **WHEN** a learner clicks `Play audio` in the News reader utility bar
- **THEN** the button toggles to `Pause audio`, highlights the first sentence, and begins Dutch audio playback while keeping unselected paragraphs at full ink contrast

#### Scenario: Clicking a word during playback auto-pauses and inspects

- **WHEN** a learner clicks a Dutch word while News audio playback is active
- **THEN** Studio immediately pauses audio playback, selects the clicked word and its enclosing sentence, and loads the word in the Inspector

#### Scenario: Importing a NOS URL from the sidebar paperclip button

- **WHEN** a non-demo learner activates the paperclip icon button next to the News filter input and submits a valid `https://nos.nl/...` URL
- **THEN** Studio calls `POST /api/studio/fetch-url` and opens the fetched article in the reader

### Requirement: Watch channel filtering, arbitrary YouTube URL playback, and fullscreen

In Watch, the sidebar SHALL provide `All channels` and `All months` filters alongside a standalone paperclip icon button next to `Filter episodes...` to open an arbitrary allowlisted YouTube URL (`youtube.com` or `youtu.be`). Videos opened via arbitrary URL MUST appear under the `Unsaved` channel category. The Watch player SHALL place its control strip (`Local`, `CC`, `YT`, `Auto-pause`, playback speed) directly below the video frame and support a dark-theater Web Fullscreen mode.

#### Scenario: Filtering Watch episodes by channel and month

- **WHEN** a learner selects a channel from `All channels` and a month from `All months`
- **THEN** Studio queries `GET /api/studio/items?source=nos_mt` with the selected `channel` and `month` filters and updates the episode list

#### Scenario: Opening a YouTube URL groups the video under Unsaved

- **WHEN** a non-demo learner submits a valid YouTube URL via the Watch paperclip button
- **THEN** Studio validates the URL under SSRF and Demo guardrails, loads the video player and available captions, and lists the item under the `Unsaved` channel

#### Scenario: Demo session blocks external URL import in Watch

- **WHEN** a Demo user attempts to submit a YouTube URL in Watch
- **THEN** the system rejects the external fetch with HTTP `403 Forbidden` and displays an informative notice

#### Scenario: Entering Web Fullscreen in Watch

- **WHEN** a learner activates Web Fullscreen in the Watch player
- **THEN** Studio switches to a dark theater viewport expanding the video and active Dutch subtitle cue while preserving click-to-lookup and an exit fullscreen control

### Requirement: Streamlined two-tab Word Inspector with POS-aware headword layout

The Word Inspector SHALL expose only two tabs (`Inspect` and `Saved`). In the `Inspect` headword block, part-of-speech and grammar badges MUST appear to the right of the headword (`noun` + `de`/`het`; `verb` + optional `sep.`/`insep.` + `hebben`/`zijn`; `adj.` only; `prep.` only), and the `[🔊 NL]` pronunciation button MUST appear to the left of the IPA phonetic transcription.

#### Scenario: Noun headword layout in Inspector

- **WHEN** a learner selects the noun `waterstanden` in a Dutch sentence
- **THEN** the Inspector displays `wa·ter·stand` with `noun` and `de` badges to its right, followed on the next row by `[🔊 NL]` to the left of `/ˈʋaːtərstɑnt/`

#### Scenario: Separable verb headword layout in Inspector

- **WHEN** a learner selects a separable verb such as `trekken ... uit`
- **THEN** the Inspector displays `uit·trek·ken` with `verb`, `sep.`, and `hebben` badges to its right, highlights both split parts in the source sentence, and shows `[🔊 NL]` to the left of the IPA

### Requirement: POS-specific collapsible detail cards and multi-POS switcher

All Inspector sections (`Detail`, `Conjugation`, `Deck`, `Context Sentence`) SHALL provide collapsible disclosure headers (`▾`). Detail cards MUST match the active part of speech (noun plural without `Form of`, verb 2×2 conjugation, adjective degrees, preposition collocations, and no `In sentence` row). Multi-POS words and dual separable/inseparable verbs MUST show only the primary POS on the headword row plus an `Also <lemma> <tag>` switcher chip below the definition.

#### Scenario: Multi-POS word renders primary POS with an Also switcher chip

- **WHEN** a learner selects `fietsen` used as a verb in context
- **THEN** the Inspector displays `fiet·sen` with `verb` and `hebben / zijn` on the headword row and renders an `Also fiets de` chip below the definition to switch to the noun entry

#### Scenario: Dual separable and inseparable verb displays stress and switcher

- **WHEN** a learner selects `voorkomen` in an inseparable context
- **THEN** the Inspector displays `voor·kó·men` with `verb`, `insep.`, and `hebben` on the headword row and renders an `Also vóór·ko·men sep.` chip below the definition

### Requirement: Deck promotion toggle and inline context sentence audio

The collapsible `Deck` section SHALL label its sentence-attachment checkbox `Save word with sentence`. The collapsible `Context Sentence` section SHALL place a compact speaker icon button at the start of the Dutch sentence and MUST NOT render separate bottom `Listen` or `Save` action buttons.

#### Scenario: Playing context sentence audio from inline icon

- **WHEN** a learner clicks the speaker icon at the beginning of the `Context Sentence` block
- **THEN** Studio plays Dutch audio for the enclosing sentence without leaving the active word inspection state
