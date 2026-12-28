# Studio PDF Bookshelf Specification

## Purpose

Defines the device-local PDF bookshelf inside Thoth Studio (`studio/`), user-partitioned IndexedDB storage, text-layer Dutch word lookup and promotion, and scanned-page Snip Region OCR integration.

## ADDED Requirements

### Requirement: Device-local user-partitioned PDF bookshelf

Thoth Studio SHALL provide a `Books` section that stores imported PDF files, page counts, last-read page numbers, and user bookmarks solely in browser IndexedDB (`thoth-studio-pdf-v1`) partitioned by authenticated `user_id`. PDF binaries and bookmarks MUST NEVER be uploaded to the backend server, persisted on server disk, or shared across different user accounts on the same browser.

#### Scenario: Importing a PDF stores it locally for the signed-in user only

- **WHEN** User A imports a local PDF file in Studio `Books` and later signs out so User B signs in on the same browser
- **THEN** User A's PDF is persisted in IndexedDB under User A's partition, zero bytes of the PDF are sent to the backend, and User B sees an empty bookshelf

#### Scenario: Deleting a local PDF removes its binary and bookmarks

- **WHEN** a user deletes a book from Studio `Books`
- **THEN** the PDF binary, reading position, and bookmarks are removed from IndexedDB immediately

### Requirement: Isolated PDF rendering and text-layer word lookup

Studio `Books` SHALL render PDF pages with a selectable text layer without bundling PDF rendering libraries into the main mobile PWA (`frontend/`). Clicking a Dutch word in a PDF with a text layer MUST open the Studio Inspector (`GET /api/lookup`, Dutch TTS playback, and `POST /api/words/promote`) with the surrounding text context when available.

#### Scenario: Clicking a word on a digital or pre-OCR'd PDF page inspects it

- **WHEN** a learner clicks a Dutch word in a PDF page containing a text layer
- **THEN** Studio opens the right-hand Inspector with `GET /api/lookup` details, pronunciation controls, and `Promote & Add`

#### Scenario: Main mobile PWA bundle excludes PDF renderer dependencies

- **WHEN** the production `frontend/` PWA bundle is built
- **THEN** `pdfjs-dist` and PDF worker assets appear only in `studio/` build outputs and never in `frontend/` precache assets

### Requirement: Scanned-page Snip Region reusing stateless capture matching

Studio `Books` SHALL provide a `Snip Region` mode that lets the user draw a rectangle over a rendered PDF page, crops the rendered canvas in memory, runs on-device browser OCR, and matches extracted Dutch text via stateless `POST /api/captures/match`. When `GET /api/captures/capabilities` reports `vision_enabled: true` for a non-demo user, Studio MAY offer an explicit button to send the cropped region transiently to stateless `POST /api/captures/enhance`.

#### Scenario: Snipping a scanned textbook paragraph matches words locally

- **WHEN** a learner draws a Snip Region over a scanned PDF page and triggers local OCR
- **THEN** Studio crops the canvas in memory, extracts text on-device, calls `POST /api/captures/match`, and displays matched Dutch lemmas in the Inspector ready for `POST /api/words/promote` without uploading the PDF

#### Scenario: Demo session hides cloud Vision enhancement and blocks promotion

- **WHEN** a Demo user opens Studio `Books` and uses Snip Region
- **THEN** on-device OCR and `POST /api/captures/match` remain available, cloud Vision enhancement is omitted, and `POST /api/words/promote` is blocked with HTTP `403 Forbidden`

### Requirement: Demo reset cleanup of local PDF state

When a Demo client receives HTTP `401` with `{"error":"demo_session_reset"}`, Studio MUST clear Demo-partitioned records from `thoth-studio-pdf-v1` alongside other local Demo caches.

#### Scenario: Hourly Demo reset clears Demo local bookshelf

- **WHEN** a Demo session receives `401 demo_session_reset`
- **THEN** Studio deletes Demo-partitioned entries from `thoth-studio-pdf-v1` before re-authenticating
