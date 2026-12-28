# Design: Thoth Studio Local PDF Bookshelf

## Context

See `proposal.md` for motivation and scope. This change builds directly on the `studio/` workspace and `POST /api/words/promote` established in `add-thoth-studio-media`, and reuses the stateless capture pipeline (`GET /api/captures/capabilities`, `POST /api/captures/match`, `POST /api/captures/enhance`) established in ADR `0009`.

## Goals / Non-Goals

**Goals:**
- Keep 100% of user textbook PDFs, page positions, and bookmarks local to the browser (zero server storage, zero copyright exposure, zero backend migrations).
- Isolate `pdfjs-dist` (and its worker) inside `studio/` so `frontend/` mobile PWA size and memory budgets (ADR `0008`) stay unchanged.
- Provide a smooth dual-path workflow: instant text-layer word clicking for digital/pre-OCR'd PDFs and in-memory canvas cropping (`Snip Region`) for scanned textbooks.

**Non-Goals:**
- Server-side PDF storage, cross-device PDF sync, or server-side OCR.
- Full-book text indexing or `pgvector` semantic search.

## Decisions

### 1. IndexedDB Schema (`thoth-studio-pdf-v1`)
- **Decision**: Create an IndexedDB database `thoth-studio-pdf-v1` inside `studio/src/storage/pdfStore.ts` with object stores:
  - `books`: keyed by `[userId, bookId]` storing `{ userId, bookId, title, sizeBytes, pageCount, currentPage, bookmarks: number[], addedAt, lastOpenedAt }`.
  - `blobs`: keyed by `[userId, bookId]` storing the raw `Blob` / `ArrayBuffer` separately so listing the bookshelf never loads multi-megabyte binaries into memory.
- **Rationale**: Separating metadata from binaries keeps bookshelf listing instant and enforces strict `userId` partitioning consistent with `packStore` and `captureStore` (ADR `0009`).

### 2. Lazy-Loaded `pdfjs-dist` Worker in `studio/`
- **Decision**: Load `pdfjs-dist` and its web worker dynamically only when the user opens the `Books` tab in `studio/`, rendering one page at a time (plus optional 1-page prefetch) and explicitly destroying `PDFPageProxy` / canvas contexts on page turn or unmount.
- **Rationale**: Prevents large scanned textbooks from exhausting browser tab memory and keeps `News`/`Watch` startup fast.

### 3. Snip Region → Local OCR + Stateless Capture Endpoints
- **Decision**: When `Snip Region` mode is active, draw a selection overlay on the active PDF canvas, extract the cropped region to an offscreen `<canvas>` (capped to the existing capture dimension/size limits), run on-device browser OCR, and submit the extracted text to `POST /api/captures/match`. If the user explicitly clicks `Enhance` (shown only when `GET /api/captures/capabilities` returns `vision_enabled: true`), submit the cropped PNG blob transiently to `POST /api/captures/enhance`.
- **Rationale**: Reuses every existing backend rate limit, daily Vision quota, and Demo guard with zero new server endpoints or schema changes.

### 4. Backward Compatibility & Backup/Restore Impact
- Zero backend schema or API changes; no impact on PostgreSQL migrations, `deploy/backup.sh`, or `deploy/restore_drill.sh`.
- Local IndexedDB PDFs are explicitly ephemeral (subject to browser storage eviction, matching ADR `0009`).

## Risks / Trade-offs

- **[Risk] Large scanned PDFs (> 100 MB) hit browser storage quota or eviction** → Mitigation: Reject files exceeding a clear client-side guard (e.g., 150 MB), display current local storage usage if `navigator.storage.estimate()` is available, and remind users that PDFs are stored locally on this browser only.
- **[Risk] Low-quality scans produce noisy on-device OCR** → Mitigation: Render the cropped snip region at 2x scale before OCR and offer the existing optional `POST /api/captures/enhance` Vision fallback when configured.
- **[Risk] `add-thoth-studio-media` not yet merged** → Mitigation: Keep this change explicitly ordered after `add-thoth-studio-media` so it plugs into the finalized `studio/` shell and `POST /api/words/promote`.
