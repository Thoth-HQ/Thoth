# 0007: Single-Host Docker Compose, Hardening, and Recovery

- **Status**: `Reconstructed` (single-host Compose & monorepo boundary reaffirmed 2026-12-25)
- **Date**: 2026-12-25

## Context

Thoth targets personal and small-group self-hosting on a single 2 vCPU / 4 GB RAM Linux host with minimal operational overhead, while still requiring container security hardening, safe deployments, offsite backups, and verified database recovery.

- **Whether alternative orchestrators (e.g., Kubernetes/k3s, Nomad) were formally evaluated during initial MVP deployment**: `Unknown / Pending Confirmation`.

## Decision

1. **Single monorepo & single-host Docker Compose**: Keep backend, frontend, scripts, and deployment manifests in one repository deployed via a 3-container Compose stack (`thoth-db`, `thoth-backend`, `thoth-caddy`), plus optional Compose overlays for shared reverse proxies (`docker-compose.proxy.yml`) and Prometheus/Grafana monitoring (`docker-compose.monitoring.yml`). Do not split repositories or commit to k3s.
2. **Container hardening**: Run `thoth-backend` as non-root `10001:10001` with `read_only: true`, `tmpfs: /tmp` (`noexec,nosuid,nodev,size=16m`), `cap_drop: [ALL]`, `no-new-privileges:true`, and explicit container memory limits (`512m` DB / `256m` backend / `128m` Caddy).
3. **Automated rollback & verified recovery**: Deploy via `deploy/remote_deploy.sh` with automatic rollback on failed health checks; run `deploy/backup.sh` with optional offsite replication; verify recoverability via isolated `deploy/restore_drill.sh` checks (core tables present, zero unvalidated constraints, validated foreign keys).

## Alternatives Considered

- **Initial MVP orchestrator comparisons**: `Unknown / Pending Confirmation`.
- **Single-node k3s / Kubernetes** — Deferred in 2026-12 review; control-plane RAM and operational complexity exceed the 2C4G budget without clear benefit.
- **Multi-repository split (backend / frontend / content)** — Deferred in 2026-12 review; increases cross-repo release coordination overhead for a focused app.

## Consequences

- **Good**: Predictable low memory footprint, simple self-hosting setup, hardened runtime surface, and tested backup/restore confidence.
- **Bad**: Vertical scaling only; container rollback cannot undo incompatible schema migrations (requiring forward-compatible migrations and DB backups).
- **Neutral**: Operational runbooks and monitoring setup live in [deploy/DEPLOY.md](../../deploy/DEPLOY.md).

## References

- [docs/Architecture.md](../Architecture.md#1-system-context--runtime-topology)
- [deploy/docker-compose.yml](../../deploy/docker-compose.yml)
- [deploy/Dockerfile](../../deploy/Dockerfile)
- [deploy/DEPLOY.md](../../deploy/DEPLOY.md)
- Commits `e701814`, `9c7d1de`
