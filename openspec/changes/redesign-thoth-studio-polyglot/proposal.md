# Proposal: Thoth Studio Polyglot Instrument Redesign & Books Library

## Why

The initial Thoth Studio release (`add-thoth-studio-media`) established an isolated `/studio/` desktop workspace for *NOS News* and *NOS Journaal in Makkelijke Taal*, but visual auditing and interactive prototyping revealed several usability gaps: a generic dashboard aesthetic with dimmed unselected paragraphs, an overly dense Word Inspector lacking part-of-speech-specific Dutch grammar layouts, no mobile support (`< 1024px` blocked), no arbitrary YouTube URL playback in Watch, and no reader or import flow for DRM-free EPUB books, plain text, subtitles, or audio-plus-transcript study. Adopting the finalized **Polyglot Instrument** design system across desktop (`1440px`), compact desktop (`1024px`), and mobile (`390px+`)—and expanding Books to support DRM-free EPUB, text, and audio alongside PDF—turns `/studio/` into a cohesive, cross-device Dutch reading and listening instrument.

## What Changes

- **Responsive Polyglot Instrument Workspace (`studio-workspace`)** — **BREAKING** removal of the `< 1024px` narrow-viewport block:
  - Replace the desktop-only notice with a full responsive mobile shell (`< 1024px`) featuring a 3-item bottom tab bar (`News`, `Watch`, `Books`), 44px touch targets, and a bottom-sheet Word Inspector.
  - Apply the finalized Polyglot Instrument typography and token system: `Newsreader` serif (non-italic Dutch headlines and prose, `20pt` desktop / `18pt` mobile body, full ink `#111317` on all paragraphs without dimming unselected sentences), `Inter` UI/definitions, `JetBrains Mono` metadata/IPA/POS badges/keycaps, Delft blue (`de`) and warm ochre (`het`) grammar accents.
  - Redesign the `/studio/` Login view into a split desktop layout (Dutch language-learning quote with interactive word gloss on the left, clean sign-in form and `Back to Thoth ↗` on the right) and a compact stacked mobile login layout.
  - Streamline top-level Studio navigation to `News`, `Watch`, and `Books` (no standalone `Vocabulary` tab or page).
- **Streamlined News Reader, Watch Player & POS-Aware Word Inspector (`studio-media-reader`)**:
  - **News**: Move `Paste URL` from the reading utility bar to a standalone paperclip (`📎`) icon button directly to the right of the `Filter...` input. Replace the utility bar button with `Play audio`, which highlights and reads from the first sentence without status filler text; clicking any word during playback auto-pauses and opens that word in the Inspector.
  - **Watch**: Add `All channels ▾` and `All months ▾` filters plus a standalone paperclip (`📎`) icon button next to `Filter episodes...` to play an arbitrary YouTube URL (stored under the `Unsaved` channel category). Place the精听 control strip (`Local`, `CC`, `YT`, `Auto-pause`, `0.85×`) directly below the video player, and add a dark-theater Web Fullscreen mode.
  - **Word Inspector**: Streamline tabs to `Inspect | Saved` (removing `Vocab`). Standardize the headword block so POS/grammar badges appear to the right of the headword (`noun` `de`/`het`; `verb` `[sep.|insep.]` `hebben`/`zijn`; `adj.`; `prep.`), and the `[🔊 NL]` pronunciation button sits to the left of the IPA transcription. Render POS-specific collapsible (`▾`) detail cards (noun plural without `Form of`; verb 2×2 conjugation with linked separable-prefix highlight; adjective 3-column degrees; preposition collocations/R-pronoun; no `In sentence` row). Handle multi-POS words (e.g., `fietsen`) and dual separable/inseparable verbs (e.g., `voorkómen` / `vóórkomen`) with a single primary POS plus an `Also <lemma> <tag>` switcher chip below the definition. Update the collapsible `▾ Deck` checkbox copy to `Save word with sentence` and place a compact speaker icon at the start of `▾ Context Sentence` (removing bottom `Listen`/`Save` buttons).
- **Local DRM-Free Bookshelf, Import, EPUB & Audio Readers (`studio-books-library`)**:
  - Introduce a device-local `Books` shelf and Readlang-inspired `Import` view (`Choose File` / `Paste Text`) supporting DRM-free `.epub`, `.txt`, `.srt`, `.vtt`, `.mp3`, and `.m4a` files (complementing `.pdf` from `add-thoth-studio-pdf-bookshelf`), with clear DRM guidance and no server upload.
  - Add a dedicated **EPUB Reader** (chapter navigation, bookmarks, `Play audio`, full-ink Dutch prose, click-word inspection and promotion on desktop and mobile).
  - Add a dedicated **Pure Audio Reader** (interactive waveform scrubber, `-5s` / `+5s`, `Auto-pause`, playback speed, synchronized clickable `.srt`/`.vtt` transcript, and word inspection/promotion on desktop and mobile).
- **Optional Grammar Metadata on Dictionary Lookup (`dictionary`)**:
  - Extend `GET /api/lookup` responses with optional, backward-compatible Dutch grammar fields (`auxiliary`, `separable`, `conjugation`, `degrees`, `collocations`, `related_lemmas`) so the POS-aware Inspector renders rich morphology when available and degrades cleanly when absent.

## Explicit Non-Goals

- **Modifying the Main Mobile PWA (`frontend/`)**: The main spaced-repetition PWA remains untouched; Studio stays an isolated `/studio/` bundle with no Service Worker.
- **Server-Side Storage or Sync of Imported Books/Audio**: Imported `.epub`, `.txt`, `.srt`, `.vtt`, `.mp3`, `.m4a`, and `.pdf` files remain strictly device-local in browser IndexedDB partitioned by `user_id`.
- **DRM Removal or Ebook Conversion**: DRM-protected ebooks (such as Kindle files) are not supported; users are directed to DRM-free `.epub` editions.
- **Standalone Studio Vocabulary Manager**: Vocabulary review and deck management remain in the main Thoth PWA (`Back to Thoth ↗`).
- **AI Chat, Micro-Writing Grading, or Server-Side Speech-to-Text**: Deferred to future changes; Pure Audio Reader relies on user-supplied or paired `.srt`/`.vtt` transcripts (and works audio-only without transcripts).

## Capabilities

### New Capabilities
- `studio-workspace`: Responsive `/studio/` shell (desktop `1440px`, compact `1024px`, mobile `390px+`), Polyglot Instrument visual and typography system, split/stacked Login experience, and `News / Watch / Books` navigation (superseding the desktop-only guard proposed in `add-thoth-studio-media`).
- `studio-media-reader`: Streamlined News reader (`📎` URL import, `Play audio` with auto-pause on word tap, full-ink prose), Watch player (`All channels`/`All months` filters, `📎` YouTube URL import into `Unsaved`, below-video control strip, Web Fullscreen), and POS-aware collapsible Word Inspector (`Inspect | Saved`).
- `studio-books-library`: Device-local `Books` shelf, Readlang-style `Choose File` / `Paste Text` import for DRM-free `.epub`, `.txt`, `.srt`, `.vtt`, `.mp3`, `.m4a`, dedicated EPUB Reader, and Pure Audio Reader with waveform and synced clickable transcript.

### Modified Capabilities
- `dictionary`: Allow `GET /api/lookup` to optionally include structured Dutch grammar metadata (`auxiliary`, `separable`, `conjugation`, `degrees`, `collocations`, `related_lemmas`) while preserving full backward compatibility.

## Impact

- **Frontend (`studio/`)**: Major UI/UX refactor of `App.tsx`, `AuthGate.tsx`, `TopBar.tsx`, `FeedRail.tsx`, `NewsReader.tsx`, `WatchPlayer.tsx`, `Inspector.tsx`, `i18n.ts`, `types.ts`, and `styles/studio.css`; new `Books` shelf, `BookImport`, `EpubReader`, `AudioReader`, and IndexedDB local library modules (isolated to `studio/`, zero impact on `frontend/` PWA bundle).
- **Backend (`backend/`)**:
  - Extend `POST /api/studio/fetch-url` (or add a dedicated YouTube URL resolution path) to accept allowlisted `youtube.com` / `youtu.be` URLs for Watch `Unsaved` playback under existing SSRF/Demo guardrails.
  - Optionally enrich `GET /api/lookup` payload with available Dutch grammar metadata without breaking existing clients or requiring destructive schema changes.
- **Documentation & ADRs**: Amend ADR `0010` (`docs/decisions/0010-desktop-studio-and-on-demand-word-promotion.md`) to reflect responsive mobile Studio support and local EPUB/Text/Audio library scope; keep alignment with ADRs `0001`, `0002`, `0006`, `0007`, `0008`, and `0009`.
- **Related Active Changes**: Builds on completed `add-thoth-studio-media` (14/14 tasks) and coordinates with `add-thoth-studio-pdf-bookshelf` (sharing the `Books` shelf and IndexedDB user-partitioning pattern).
