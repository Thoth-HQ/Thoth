# Tasks: Thoth Studio Local PDF Bookshelf

> **Prerequisite**: Complete and merge `add-thoth-studio-media` first (`studio/` shell, Inspector, and `POST /api/words/promote`).

## Phase P1 — Local IndexedDB Bookshelf & PDF Renderer

- [ ] **P1.1** Add `pdfjs-dist` to `studio/package.json` (strictly isolated from `frontend/`) and configure Vite worker bundling for `/studio/`.
- [ ] **P1.2** Implement `studio/src/storage/pdfStore.ts` (`thoth-studio-pdf-v1`) with separate `books` metadata and `blobs` binary stores partitioned by `user_id`, including Demo reset cleanup.
- [ ] **P1.3** Add `Books` tab/route in `studio/` with local PDF import (file size guard, drag-and-drop), bookshelf grid, delete action, page navigation, and per-book bookmarks.

## Phase P2 — Text-Layer Lookup & Scanned-Page Snip Region

- [ ] **P2.1** Build `PdfReader` component rendering `pdfjs-dist` canvas + selectable text layer with proper resource cleanup on page change/unmount; wire word clicks to the existing Studio Inspector (`GET /api/lookup`, Dutch TTS, `POST /api/words/promote`).
- [ ] **P2.2** Build `Snip Region` overlay: drag rectangle over rendered PDF canvas, crop at 2x scale in memory, run on-device browser OCR, call stateless `POST /api/captures/match`, and optionally invoke `POST /api/captures/enhance` when `GET /api/captures/capabilities` reports `vision_enabled: true` for non-demo users.
- [ ] **P2.3** Wire matched words from Snip Region into the Studio Inspector for one-click `Promote & Add` to private decks.

## Phase P3 — Verification & Documentation

- [ ] **P3.1** Add Vitest unit tests for `pdfStore` (`user_id` isolation, Demo wipe, bookmark persistence) and Snip Region coordinate/crop logic.
- [ ] **P3.2** Add Playwright E2E test verifying local PDF import, text-layer lookup, zero network upload of PDF bytes, and `frontend/` bundle exclusion of `pdfjs-dist`.
- [ ] **P3.3** Update `docs/Architecture.md` and `docs/testing.md` to document the `studio/` local PDF bookshelf.
  - Verify: `make check-all && openspec validate --all --strict --no-interactive`.
