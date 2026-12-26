# 0008: iOS PWA Constraints and Minimalist UI Architecture

- **Status**: `Accepted` (iOS PWA constraints accepted at MVP Gate 3/4; 4-section navigation `Reconstructed`; UI rules & device Dutch TTS fallback confirmed 2026-12-25)
- **Date**: 2026-12-25

## Context

Thoth is primarily used one-handed as an installed iOS Safari standalone PWA as well as on desktop browsers. iOS WebKit imposes strict autoplay policies, dynamic viewport height behavior, and aggressive storage eviction, while the product aims for a calm, minimalist interface with zero visual clutter and reliable pronunciation even when pre-generated MP3s are absent.

- **Original historical motivation for the superseded 3-section navigation and alternative audio/caching strategies beyond avoiding `new Audio()`**: `Unknown / Pending Confirmation`.

## Decision

1. **4-section navigation & compile-time registry**: Use four localized sections (`Home`, `Practice`, `Library`, `Me`) driven by a compile-time `FeatureModule` registry (`frontend/src/features/registry.ts`), superseding the legacy 3-section navigation while keeping legacy route redirects.
2. **iOS PWA browser constraints**:
   - Use `100dvh` with safe-area insets (never `100vh`).
   - Maintain a single global `<audio>` element (`frontend/src/audio/player.ts`) unlocked synchronously on the first user gesture and reused across word transitions (never `new Audio()` per word).
   - Enforce Service Worker `NetworkOnly` (`cache: 'no-store'`) and Caddy `Cache-Control: no-store` for `/api/*` to prevent cross-account cache leakage; cache `/audio/*` with `CacheFirst` (max 500 entries, 30-day expiry).
3. **Minimalist bilingual UI guardrails**: Use concise English or Simplified Chinese UI chrome (Dutch reserved for target words, `de`/`het` articles, grammar, and examples); zero secondary filler subtitles; no `xxx · xxx` concatenated metadata (middle dots only for authentic Dutch syllable breaks); no internal/technical terms (`Europe/Amsterdam`, `Stage 0`, `FSRS`, pack versions, byte sizes).
   - Migration `014` adds a single synced Language preference (`en` by default, or `zh`). Use typed catalogs for UI copy and fall back to English per missing or blank translation. Keep the selector on one row.
4. **Unified pronunciation fallback (implemented)**: Expose a play action for all words and examples using a fixed fallback chain: existing audio file → device `nl-NL` TTS → other device `nl-*` TTS → configured server TTS (disabled in Demo) → unavailable notice. Never read Dutch with non-Dutch voices.

## Alternatives Considered

- **Creating `new Audio()` on each word transition** — Rejected at MVP because iOS Safari blocks autoplay outside a direct user gesture.
- **Caching `/api/*` in Service Worker** — Rejected at MVP to prevent cross-account data leakage and stale study state.
- **Runtime plugin system or YAML course DSL for practice modules** — Rejected in favor of a typed compile-time `FeatureModule` registry.
- **Hiding pronunciation buttons when MP3s are missing** — Rejected in 2026-12 review; device Dutch TTS provides zero-cost pronunciation for starter examples and self-imported decks.
- **Original 3-section navigation rationale**: `Unknown / Pending Confirmation`.

## Consequences

- **Good**: Reliable iOS autoplay and viewport layout, zero cross-account API caching, consistent minimalist UI, and universal pronunciation coverage once device TTS fallback is wired.
- **Bad**: Legacy route redirects must be maintained; device Dutch TTS quality varies by OS and browser; iOS may evict cached audio under storage pressure.
- **Neutral**: Public UI rules live in [AGENTS.md](../../AGENTS.md#4-shared-ui--copy-guardrails) without depending on gitignored local tooling directories.

## References

- [AGENTS.md](../../AGENTS.md#4-shared-ui--copy-guardrails)
- [docs/Architecture.md](../Architecture.md#5-frontend-architecture--client-storage)
- [frontend/vite.config.ts](../../frontend/vite.config.ts)
- [frontend/src/audio/player.ts](../../frontend/src/audio/player.ts)
- [frontend/src/features/registry.ts](../../frontend/src/features/registry.ts)
- Commits `4b5b508`, `99e8c56`, `3f8bc13`
