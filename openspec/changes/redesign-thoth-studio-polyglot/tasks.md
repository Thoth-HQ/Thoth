# Tasks: Thoth Studio Polyglot Instrument Redesign & Books Library

## 1. Backend Extensions (Watch YouTube URL Import & Optional Lookup Grammar)

- [x] 1.1 Extend `POST /api/studio/fetch-url` in `backend/internal/application/studio`, `backend/internal/infra/studio`, and `backend/internal/interfaces/http/studio` to accept allowlisted `youtube.com` / `youtu.be` URLs outside DB transactions, upsert into `studio_media_items` with `channel='Unsaved'` on insert (preserving existing curated channel on conflict), enforce SSRF public-IP and `DEMO_MODE` (`403`) guards, and add unit + router tests verified with `go test -race ./backend/internal/.../studio/... ./backend/internal/interfaces/http/router/...`.
- [x] 1.2 Extend `GET /api/lookup` response DTOs with optional `omitempty` Dutch grammar fields (`auxiliary`, `separable`, `conjugation`, `degrees`, `collocations`, `related_lemmas`) populated when available in dictionary/curated data, add backward-compatibility tests verifying omission when absent, and run `make test-backend`.

## 2. Polyglot Instrument Design System, Responsive Shell & Login (`studio/`)

- [x] 2.1 Update `studio/src/styles/studio.css`, `studio/index.html` (fonts: `Newsreader`, `Inter`, `JetBrains Mono`), and `studio/src/i18n.ts` to implement the Polyglot Instrument tokens (`#F5F6F8`, `#FFFFFF`, `#111317` full ink with no paragraph dimming, `#1D4ED8` Delft blue, `#B45309` ochre, `20pt` desktop / `18pt` mobile upright serif body, zero middle-dot metadata strings), and verify with `npm --prefix studio run build`.
- [x] 2.2 Refactor `studio/src/App.tsx` and `studio/src/components/TopBar.tsx` to remove the `< 1024px` narrow-viewport block, implement the 3-breakpoint responsive shell (`>= 1280px` 4-region, `1024px`–`1279px` compact drawer, `< 1024px` single-column with 3-item `News / Watch / Books` bottom tab bar and 44px touch targets), remove any standalone Vocabulary tab, and verify layout tests with `npm --prefix studio test`.
- [x] 2.3 Redesign `studio/src/components/AuthGate.tsx` into the split desktop Login view (Dutch motto + interactive `taal` gloss on left, sign-in form + `Back to Thoth` on right, no bottom-left section links) and stacked mobile Login view, add Vitest coverage in `studio/src/App.test.tsx`, and verify with `npm --prefix studio test`.
- [x] 2.4 Amend `docs/decisions/0010-desktop-studio-and-on-demand-word-promotion.md` to document responsive mobile `/studio/` support and device-local Books scope, and verify `git diff --check`.

## 3. News Reader, Watch Player & POS-Aware Word Inspector (`studio/`)

- [x] 3.1 Refactor `studio/src/components/FeedRail.tsx` and `studio/src/components/NewsReader.tsx` to move `Paste URL` to a standalone paperclip (`📎`) icon button next to `Filter...`, replace the utility bar button with `Play audio` (highlighting from Sentence 1 without status filler or `Words in this sentence`), auto-pause on word click during playback, and add Vitest unit tests verified with `npm --prefix studio test`.
- [x] 3.2 Refactor `studio/src/components/WatchPlayer.tsx` and `studio/src/components/FeedRail.tsx` to add `All channels` and `All months` filters, standalone paperclip (`📎`) YouTube URL import into the `Unsaved` channel, below-video control strip (`Local`, `CC`, `YT`, `Auto-pause`, `0.85×`), dark-theater Web Fullscreen mode, and mobile stacked player + compact bottom word bar; add tests verified with `npm --prefix studio test`.
- [x] 3.3 Refactor `studio/src/components/Inspector.tsx` to expose `Inspect | Saved` tabs only, place POS/grammar badges to the right of the headword (`noun` `de`/`het`, `verb` `[sep.|insep.]` `hebben`/`zijn`, `adj.`, `prep.`), place `[🔊 NL]` left of IPA, render collapsible (`▾`) POS-specific cards (noun plural without `Form of`, verb 2×2 conjugation with separable-prefix highlight, adjective degrees, preposition collocations, no `In sentence`), render `Also <lemma> <tag>` switcher chips for multi-POS and dual-verb entries, update `▾ Deck` checkbox copy to `Save word with sentence`, and place an inline speaker icon at the start of `▾ Context Sentence`; add component tests verified with `npm --prefix studio test`.

## 4. Local Books Shelf, DRM-Free Import, EPUB & Audio Readers (`studio/`)

- [x] 4.1 Add client-side ZIP/EPUB parsing dependency (`fflate`, isolated to `studio/package.json`) and build `studio/src/storage/booksDb.ts` (`thoth-studio-books-v1` IndexedDB store partitioned by `user_id`, with `QuotaExceededError` handling and Demo reset cleanup), plus unit tests verified with `npm --prefix studio test`.
- [x] 4.2 Implement `BooksShelf` and Readlang-style `BookImport` (`Choose File` / `Paste Text` supporting DRM-free `.epub`, `.txt`, `.srt`, `.vtt`, `.mp3`, `.m4a`, and `.pdf`, rejecting DRM-encrypted `.epub` with clear error copy) across desktop and mobile layouts, with unit tests verified with `npm --prefix studio test`.
- [x] 4.3 Implement `EpubReader` (chapter TOC, bookmarks, `Play audio`, full-ink Dutch prose, click-word inspection and promotion via desktop Inspector or mobile bottom sheet, persistent chapter progress) and verify with Vitest tests (`npm --prefix studio test`).
- [x] 4.4 Implement `AudioReader` (Web Audio waveform peak generation with memory-safe fallback, single reused `<audio>` element, `-5s` / `+5s`, `Auto-pause`, playback speed, synchronized clickable `.srt`/`.vtt` transcript, `CC` transcript attachment, and click-word auto-pause inspection on desktop and mobile) and verify with Vitest tests (`npm --prefix studio test`).

## 5. End-to-End Verification & Regression Checks

- [x] 5.1 Run full static analysis, `CGO_ENABLED=0` build, Studio bundle isolation check (confirming `frontend/` PWA precache excludes Studio and `fflate`), and unit/integration test suites via `make lint && make test`.
- [x] 5.2 Add Playwright smoke tests covering desktop (`1440×900`) and mobile (`390×844`) `/studio/` flows (Login, News `Play audio` + word tap auto-pause, POS-aware Inspector, Watch `All channels` + fullscreen, Books `.txt`/`.epub`/`.mp3` local import) and run `make e2e`.

## Workflow follow-up

- Archive `add-thoth-studio-media` (14/14 complete) and sync main specs before archiving `redesign-thoth-studio-polyglot`.
- After implementation and review, run `openspec validate --all --strict --no-interactive` and archive `redesign-thoth-studio-polyglot`.
