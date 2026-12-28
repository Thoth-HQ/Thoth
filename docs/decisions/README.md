# Architectural Decision Records (ADRs)

This directory records lasting architectural decisions for Thoth using pure Markdown ([adr-template.md](./adr-template.md)).

## Status Definitions

- **Accepted**: Confirmed architectural decision backed by project sign-off.
- **Reconstructed**: Recovered from implemented code and Git history; missing historical rationale or alternatives are explicitly marked `Unknown / Pending Confirmation`.
- **Proposed**: Under consideration, not yet accepted.
- **Deprecated**: No longer recommended without a direct replacement.
- **Superseded**: Replaced by a newer ADR.

## Index

| ADR | Title | Status | Date |
|---|---|---|---|
| [0001](./0001-modular-monolith-and-ddd-boundaries.md) | Go 4-Layer Modular Monolith and Allowed Exceptions | `Reconstructed` | 2026-12-25 |
| [0002](./0002-shared-word-identity-and-deck-ownership.md) | Shared Word Identity and Public/Private Deck Ownership | `Accepted` | 2026-12-25 |
| [0003](./0003-two-layer-memory-scheduling-and-fsrs.md) | Two-Layer Memory Scheduling and Cross-Day FSRS | `Accepted` | 2026-12-25 |
| [0004](./0004-atomic-study-writes-and-idempotency.md) | Atomic Study Writes and Idempotency | `Reconstructed` | 2026-12-25 |
| [0005](./0005-read-side-offline-packs-and-deferred-offline-writes.md) | Read-Side Offline Packs and Deferred Offline Writes | `Reconstructed` | 2026-12-25 |
| [0006](./0006-open-source-licensing-starter-deck-and-demo-isolation.md) | Open-Source Licensing, Starter Deck, and Demo Isolation | `Reconstructed` | 2026-12-25 |
| [0007](./0007-single-host-compose-hardening-and-recovery.md) | Single-Host Docker Compose, Hardening, and Recovery | `Reconstructed` | 2026-12-25 |
| [0008](./0008-ios-pwa-and-minimalist-ui-constraints.md) | iOS PWA Constraints and Minimalist UI Architecture | `Accepted` | 2026-12-25 |
| [0009](./0009-local-capture-history-and-transient-vision.md) | Device-Local Capture History and Transient Cloud Vision | `Accepted` | 2026-12-26 |
| [0010](./0010-desktop-studio-and-on-demand-word-promotion.md) | Desktop Thoth Studio and On-Demand Word Promotion | `Accepted` | 2026-12-27 |
