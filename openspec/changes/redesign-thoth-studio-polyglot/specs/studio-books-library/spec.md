# Studio Books Library Specification

## Purpose

Defines the device-local Books shelf, DRM-free file and text import workflow, EPUB Reader, and Pure Audio Reader in Thoth Studio across desktop and mobile viewports.

## ADDED Requirements

### Requirement: Device-local user-partitioned Books shelf

Thoth Studio SHALL provide a `Books` section displaying a grid of locally imported items (PDF, DRM-free EPUB, plain text, and audio with optional synced transcripts) stored solely in browser IndexedDB partitioned by authenticated `user_id`. Imported files MUST never be uploaded to the backend server. Each shelf item MUST display its title, format or author cue, and reading/listening progress bar, with a filter input and `+ Import` action.

#### Scenario: Authenticated user views personal local shelf

- **WHEN** User A opens `Books` after importing an `.epub` and an `.mp3` on the current device
- **THEN** Studio displays User A's shelf cards with progress indicators, and switching to User B on the same browser does not expose User A's imported items

#### Scenario: Books shelf filters locally imported titles

- **WHEN** a learner types a query into `Filter books...`
- **THEN** Studio filters visible shelf cards client-side without issuing backend requests

### Requirement: Readlang-style DRM-free file and text import

Activating `+ Import` SHALL open an import view offering `Choose File` and `Paste Text` modes (two-column on desktop, segmented tabs on mobile). `Choose File` MUST accept `.epub` (DRM-free), `.txt`, `.srt`, `.vtt`, `.mp3`, `.m4a`, and `.pdf` files and MUST clearly inform users that DRM-protected ebooks cannot be imported. On successful import, Studio MUST persist the item to user-partitioned IndexedDB and open its corresponding reader immediately.

#### Scenario: Importing a DRM-free EPUB opens the EPUB Reader

- **WHEN** a learner selects a valid DRM-free `.epub` file via `Choose File`
- **THEN** Studio parses chapters client-side, saves the book to local IndexedDB under the caller's `user_id`, and navigates directly to the EPUB Reader at Chapter 1

#### Scenario: Selecting a DRM-protected EPUB fails gracefully

- **WHEN** a learner selects a DRM-encrypted `.epub` file
- **THEN** Studio rejects the file without storing a corrupt entry and displays a clear error explaining that DRM-protected ebooks are unsupported

#### Scenario: Pasting Dutch text creates a local reading document

- **WHEN** a learner pastes Dutch prose into `Paste Text` and submits
- **THEN** Studio stores the text locally under the caller's `user_id` and opens it in the interactive Dutch reader

### Requirement: Interactive EPUB Reader with chapters and word inspection

The EPUB Reader SHALL render chapter prose using the Polyglot Instrument full-ink serif typography (`20pt` desktop / `18pt` mobile) with chapter navigation (`TOC`), bookmarking, `Play audio`, and click-to-lookup word inspection and deck promotion via existing `GET /api/lookup` and `POST /api/words/promote` endpoints. On mobile, tapping a word MUST open the bottom-sheet Inspector.

#### Scenario: Clicking a word in an EPUB chapter opens the Inspector

- **WHEN** a learner clicks `voorgerecht` in an imported EPUB chapter
- **THEN** Studio highlights the word with its `het` grammar accent, highlights the enclosing sentence, and loads `voor·ge·recht` in the Word Inspector (right pane on desktop, bottom sheet on mobile)

#### Scenario: Navigating chapters persists local reading position

- **WHEN** a learner switches from Chapter 1 to Chapter 2 in the EPUB Reader
- **THEN** Studio updates the book's saved chapter progress in local IndexedDB and reflects the updated progress on the Books shelf

### Requirement: Pure Audio Reader with waveform scrubber and synced transcript

Importing an audio file (`.mp3`, `.m4a`, with optional paired `.srt` or `.vtt` transcript) SHALL open the Pure Audio Reader displaying an interactive waveform scrubber, current/total time, play/pause, `-5s` / `+5s` seek buttons, `Auto-pause`, playback speed selector, and a synchronized clickable transcript stream. Clicking any transcript word MUST pause playback when active and open the Word Inspector.

#### Scenario: Audio playback synchronizes active transcript cue

- **WHEN** a learner plays an imported `.mp3` paired with an `.srt` transcript
- **THEN** the waveform progress advances in real time, highlights the active timestamped cue, and auto-pauses at cue boundaries when `Auto-pause` is enabled

#### Scenario: Audio file without transcript remains playable with caption attachment

- **WHEN** a learner opens an imported `.mp3` that has no paired `.srt`/`.vtt` file
- **THEN** Studio plays the audio with full waveform and seek controls and provides a `CC` control to attach a local `.srt`/`.vtt` transcript

### Requirement: Demo mode safety for local Books

In `DEMO_MODE`, local Books reading and audio playback SHALL remain usable ephemerally in the browser, while backend write endpoints (`POST /api/words/promote`, `POST /api/favorites/examples`) MUST remain blocked with HTTP `403 Forbidden`, and Demo reset MUST clear the Demo user's local Books IndexedDB partition.

#### Scenario: Demo reset clears local Books partition

- **WHEN** a Demo session is reset
- **THEN** Studio deletes all locally stored Books entries partitioned under the Demo `user_id`
