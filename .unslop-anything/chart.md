# Chart

Stack: React 19, TypeScript, Vite 8, Tailwind CSS 4
Platforms: web (iOS Safari standalone PWA at 402×874 CSS px, DPR 3, and desktop web)
Visits: on

## Top tasks
1. Learn new vocabulary in a three-dot session (`/` → `/learn`).
2. Review words due under FSRS (`/` → `/review`).
3. Select a deck, browse saved words and check study statistics (`/decks`, `/stats`).

## Users and context
B1–B2 Dutch learners study one-handed on mobile during short breaks or on desktop web.

## Brand
- Color: `frontend/src/styles/tokens.css` defines canvas #f2dfe3, ink #1a1a1e, muted #4a4a52, soft #63636c, white glass at 68% and 86%, white borders at 72%, veil #f6eef0 at 72%, teal #10b981, teal ink #047857, terracotta #d95d28, noun #1d4ed8, amber #b45309 and bar #f59e0b, danger #b91c1c and bar #ef4444, primary action #1f2229.
- Type: All screens use -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", system-ui, sans-serif at weights 400, 500, 600 and 700.
- Keep: Full-bleed Dutch sunrise painting (`/wallpapers/dutch-dawn.png`) with light frosted glass surfaces and a vertical three-dot mastery indicator with accessible text for stages 0–3.
- Style: none

## Accepted
- glass-everywhere: Light frosted surfaces preserve the painting behind readable content (Thoth MVP design, Task 3.1, 2026-12-13).
- status-dot: Three dots fill from the bottom to convey mastery with an `aria-label` for the stage. Decorative dots are excluded (Thoth MVP design, Task 3.1, 2026-12-13).

## Off limits
- `frontend/public/wallpapers/dutch-dawn.png`: Approved original artwork.
