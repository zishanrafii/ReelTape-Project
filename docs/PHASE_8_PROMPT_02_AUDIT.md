# Phase 8 Prompt 02 — Cloud Sync Architecture Audit

## Scope

Deliver an optional, provider-neutral cloud synchronization foundation while keeping IndexedDB the local source of truth. The prompt covers portable snapshot preparation, conditional remote revisions, upload/download coordination, persistent offline work, sync status metadata and safe conflict detection.

## Existing architecture inspected

- `src/storage/idb.js`: shared IndexedDB connection and versioned schema.
- `src/storage/projectStore.js` and `src/storage/audioStore.js`: authoritative local project/audio persistence and immutable asset identity.
- `src/export/projectZip.js`: portable `.rtzip` archive builder/reader.
- `src/storage/backup.js`: existing local backup/restore path.
- `src/ui/projectHub.js` and `src/app.js`: existing project UI and app wiring.

## Design decisions

1. Local project save, create, open, export and backup remain independent of cloud availability or account state.
2. Cloud payload is the existing portable `.rtzip`; no second project serialization format is introduced.
3. SHA-256 identifies the exact archive bytes. CRC-32 is not used as a security identity.
4. Remote writes use compare-and-swap semantics (`baseRevision` / HTTP `If-Match`); HTTP 409/412 becomes a conflict and never a silent overwrite.
5. Offline queue rows contain only project id, direction, timestamps and retry/error metadata — never project audio or archive payloads.
6. Sync metadata is stored separately from project records. Existing projects and audio assets are not rewritten during schema upgrade.
7. Provider integration is injected through an adapter. No vendor, endpoint, account, credentials, paid service or backend is assumed or provisioned.
8. Incremental optimization currently operates at project-revision level: identical checksums skip transfer. Binary asset/chunk delta transfer and resumable large uploads are not claimed.

## Explicitly out of scope / deferred

- Account and workspace creation, identity, OAuth/token lifecycle and authorization (Prompt 03).
- Real-time collaboration and presence (Prompt 04).
- Server provisioning, provider-specific API implementation, billing and live cloud QA.
- UI conflict-resolution choices; the engine detects conflicts and safely refuses overwrite, but a later UX step must expose user choices.
- Client-side encryption/key recovery and server-side retention policy.
- Binary asset-level delta sync and resumable chunk uploads.

## Safety checks

- Reject non-HTTPS adapter endpoints.
- Preserve local data when remote/local revisions diverge.
- Reject a remote project id mismatch before applying a downloaded archive.
- Validate downloaded archives through the existing `.rtzip` reader before saving.
- Keep queue entries retryable after network failures; do not delete failed work.
- A remote project already present but not linked to local sync metadata is treated as a conflict if its checksum differs.

## UI/design

No UI or CSS redesign was made. This prompt establishes the sync service foundation; account/provider setup and meaningful project-level controls depend on Prompt 03 and the eventual provider contract. No fake sync toggle or placeholder cloud status was added.
