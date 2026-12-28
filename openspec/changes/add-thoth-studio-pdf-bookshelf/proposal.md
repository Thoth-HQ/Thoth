# Proposal: Thoth Studio Local PDF Bookshelf

## Why

Dutch B1–B2 learners frequently study from personal digital or scanned textbooks (such as *De Sprong*) alongside news and video. Adding a device-local PDF bookshelf to Thoth Studio lets learners click text-layer words or snip scanned regions to look up, promote, and save vocabulary directly into Thoth while keeping copyrighted or private textbook files 100% on the user's browser with zero server storage or copyright exposure.

## What Changes

- **Books Section in Thoth Studio (`/studio/`)**: Add a `Books` view inside `studio/` (building on the workspace established by `add-thoth-studio-media`), bundling `pdfjs-dist` exclusively in `studio/` so the main mobile PWA bundle remains unaffected.
- **Device-Local User-Partitioned Storage**: Store imported PDF binaries, page counts, last-read page, and user bookmarks solely in browser IndexedDB (`thoth-studio-pdf-v1`) partitioned by authenticated `user_id`. Files are never uploaded to the server or committed to Git.
- **Text-Layer Word Lookup & Promotion**: Render PDF pages with `pdfjs-dist` canvas and selectable text layer so clicking words in digital or pre-OCR'd PDFs opens the existing Studio Inspector (`GET /api/lookup`, Dutch TTS playback, and `POST /api/words/promote`).
- **Scanned-Page Snip Region (OCR)**: Provide a rectangular `Snip Region` selector that crops the rendered PDF canvas in memory, runs on-device browser OCR, and matches words via stateless `POST /api/captures/match` (with optional stateless `POST /api/captures/enhance` when cloud Vision is enabled and the user is non-demo).
- **Demo & Eviction Safety**: Keep PDF reading/local OCR functional as an ephemeral browser feature, respect `DEMO_MODE` restrictions on `POST /api/captures/enhance` and `POST /api/words/promote`, clear Demo IndexedDB state on Demo reset, and surface non-intrusive storage-eviction/export expectations consistent with ADR `0009`.

## Explicit Non-Goals

- **Server-Side PDF Upload or Sync**: PDF files, page images, and bookmarks are never stored on the server or synced across devices.
- **Server-Side PDF OCR Processing**: Operators/learners who want permanent text layers on scanned books run local tools (e.g., `ocrmypdf -l nld`) outside Thoth.
- **Textbook Vector Search (`pgvector`) or AI Q&A**: Deferred to future changes.
- **Mobile PWA PDF Reader**: Excluded to protect mobile bundle size and iOS memory limits.

## Capabilities

### New Capabilities
- `studio-pdf-bookshelf`: Device-local IndexedDB PDF library partitioned by `user_id`, `pdfjs-dist` rendering with text-layer lookup, bookmarks, and scanned-page Snip Region integrating with on-device OCR and stateless capture matching/enhancement.

### Modified Capabilities
- None. Reuses `studio-workspace`, `word-promotion`, `dictionary`, and `photo-capture` stateless endpoints without altering their contracts.

## Impact

- **Frontend (`studio/`)**: Adds `pdfjs-dist` dependency (isolated to `studio/`), `thoth-studio-pdf-v1` IndexedDB store, `Books` route/view, PDF canvas/text-layer viewer, and Snip Region canvas-crop + OCR integration.
- **Backend**: Zero new migrations or backend endpoints required; reuses existing `GET /api/lookup`, `GET /api/tts/lookup`, `POST /api/captures/capabilities`, `POST /api/captures/match`, `POST /api/captures/enhance`, and `POST /api/words/promote`.
- **Dependencies & ADRs**: Depends on `add-thoth-studio-media` for the `studio/` workspace shell and `POST /api/words/promote`; aligns with ADRs `0006`, `0008`, and `0009`.
