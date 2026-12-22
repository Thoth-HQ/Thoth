# Chart

Stack: React 19, TypeScript, Vite 8, Tailwind CSS 4
Platforms: web (iOS Safari standalone PWA at 402×874 CSS px, DPR 3, and desktop web)
Visits: on

## Top tasks
1. Learn new vocabulary in a three-dot session (`/` → `/learn`).
2. Review words due under FSRS (`/` → `/review`).
3. Practice targeted drills (`/practice` → `/practice/{articles,spelling,verbs,cloze,mistakes,audio}`, `/practice/grammar/{v2,separable}`, `/review?mode=weak`).
4. Look up Dutch words, capture photos, switch decks and browse saved items (`/library`). Check statistics and preferences (`/me`).

## Users and context
Dutch learners (CEFR A0–C2) study one-handed on mobile during short breaks or on desktop web.

## Brand
- Color: `frontend/src/styles/tokens.css` defines canvas #f2dfe3, warm paper #f6f5f4, ink #1a1a1e, muted #4a4a52, soft #63636c, white glass at 68% and 86%, white borders at 72%, veil #f6eef0 at 72%, teal #10b981, teal ink #047857, terracotta #d95d28, noun #1d4ed8, amber #b45309 and bar #f59e0b, danger #b91c1c and bar #ef4444, primary action #1f2229.
- Type: All screens use -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", system-ui, sans-serif at weights 400, 500, 600 and 700.
- Keep: Full-bleed Dutch sunrise painting (`/wallpapers/dutch-dawn.png`) with light frosted glass surfaces, a vertical three-dot mastery indicator with accessible text for stages 0–3, the inline Delft-blue `de` article pill (`rgba(29, 78, 216, 0.10)` fill, `#1d4ed8` text, pill corners) placed beside the Dutch headword, and calm warm paper (`#f6f5f4`) grouped white cards (`#ffffff`) for `Practice`, `Library`, and `Me`. Primary navigation uses four always-visible one-word English labels (`Home`, `Practice`, `Library`, `Me`) on the mobile bottom bar and desktop left sidebar.
- Style: none

## Accepted
- glass-everywhere: Light frosted surfaces preserve the painting behind readable content (Thoth MVP design, Task 3.1, 2026-12-13).
- status-dot: Three dots fill from the bottom to convey mastery with an `aria-label` for the stage. Decorative dots are excluded (Thoth MVP design, Task 3.1, 2026-12-13).

## UI & Copy Guardrails
- **English UI only**: All UI chrome, navigation labels, headings, buttons, and preferences must be concise English. Dutch is reserved strictly for target words, `de`/`het` articles, grammar forms, and example sentences.
- **Minimalist, zero-filler copy**: Keep every screen airy and sparse, consistent with existing implemented screens and `.agents/skills/unslop-anything/`. Do not add explanatory secondary descriptions under headings, plan cards, or preference rows (`Label` on the left, single value or toggle on the right).
- **No middle-dot metadata (`xxx · xxx`)**: Strictly prohibit explanatory or concatenated middle-dot metadata anywhere in UI copy (middle dots are allowed only inside authentic Dutch syllable breaks such as `voor·be·rei·ding`).
- **No internal/technical leakage**: Never display backend or implementation strings in user-facing UI (such as `Europe/Amsterdam`, `Stage 0`, `FSRS`, cache versions, or payload byte sizes).
- **Home screen cleanliness**: Keep the upper sunrise sky unobstructed above the centered `Check in` card; never place CEFR/level pills (such as `B1–B2`) or status chips in top corners; keep `Learn` and `Review` cards to label + count only.
- **Learn screen flow**: Never add synthetic mode/stage switcher bars (`Quiz / Context / Detail`); progress through natural study interactions only. Retain the inline Delft-blue `de` article pill beside the Dutch headword.
- **Preferences cleanliness**: Do not include a `Language level` or `definition mode` selector block.
- **Frontend design ownership**: All frontend UI design, layout polish, and visual/UX optimization must be performed directly by **Gemini or Claude (Antigravity)** referencing the existing implemented screens and `.agents/skills/unslop-anything/`; never delegate frontend UI design or UI optimization to Codex.

## Visual References
- Approved concept layout, airy spacing, English UI copy, inline `de` article pill, and grouped paper panels:
  ![Thoth UI Concept](./references/thoth-ui-concept.png)
- Approved photo capture gallery, standard/enhanced detail, and review photo context layout:
  ![Thoth Capture Concept](./references/capture-ui-concept.png)
- Anti-pattern to avoid (`xxx · xxx` middle-dot explanatory metadata and technical byte/version leakage):
  ![Avoid middle-dot metadata](./references/avoid-middledot-meta.png)

## Off limits
- `frontend/public/wallpapers/dutch-dawn.png`: Approved original artwork.
