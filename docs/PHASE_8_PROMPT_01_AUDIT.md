# Phase 8 Prompt 01 — Project Portability Audit

**Base:** `ReelTape_Phase7_Prompt05_Plugin_Ecosystem_Complete.zip`  
**Scope:** Project Portability only. No cloud account, sync service or collaboration behavior is introduced in this prompt.

## Existing foundation retained

- `.rtzip` format 1 (legacy per-track files) and format 2 (separate audio assets) are already supported.
- Streaming export and lazy Blob-based import are already present.
- Existing fixtures from the original Phase 2 exporter are part of the regression suite.
- Full-library backup is an outer ZIP containing independently importable `.rtzip` files.
- Project data is stored in IndexedDB independently of the archive format; the existing cross-chunk-size test models transfer to a second device/storage configuration.

## Findings addressed

1. ZIP central-directory parsing previously stopped silently on malformed records and did not require the parsed record count/byte length to match the EOCD.
2. Duplicate names, unsafe archive paths, multi-disk/encrypted entries and local-vs-central header disagreement were not consistently rejected.
3. Project manifests accepted unsupported shapes/versions and unsafe referenced file paths.
4. Full-backup restore did not verify each nested `.rtzip` against its outer ZIP checksum and could process project entries not declared in the manifest.
5. Portable project metadata omitted `createdAt`, `savedBy`, `favorite` and `summary` even though those values exist in the project record.

## Changes

- Hardened EOCD, central-directory, entry-count, path, duplicate-name, encryption and bounds validation in `src/export/zipReader.js`.
- Added local/central header consistency checks, STORE size checks and CRC verification before accepting entry data.
- Added project manifest validation for project id, supported format versions, tracks, audio metadata and safe paths in `src/export/projectZip.js`.
- Preserved portable project timestamps, save source, favourite state and summary metadata without exposing internal IndexedDB chunk/storage fields.
- Hardened full-backup restore: validates manifest and unique safe ids, verifies each outer nested-project CRC, checks embedded project id against manifest id, and restores only declared project entries with per-project failure isolation.
- Updated docs and service-worker cache version to `reeltape-v2.22.0`.

## Compatibility and non-goals

- Existing format 1/2 archive layout is unchanged; original Phase 2 fixtures remain in the test suite.
- ZIP writer remains STORE-only and ZIP64 remains unsupported (under-4-GB archive limits). DEFLATE-compressed third-party ZIPs are still rejected with a clear error.
- CRC-32 detects accidental corruption; it is not a cryptographic authenticity signature.
- Full backups still omit project version history and restore a same-id project by overwriting it. Copy/overwrite selection is future work.
- No cloud upload, accounts, collaboration, remote storage, paid API, local AI runtime or model download was added.
- No CSS/design-system files were changed.

## QA limitations

- Production build is blocked in this environment because `vite` is not installed; no dependency download was attempted.
- Real-browser, Android/iOS, Firefox/Safari and large-device transfer QA remain pending.
