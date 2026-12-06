# ReelTape 2.8.0 — Release Checklist

## Release contents
- [x] Phase 10 Prompt 01–06 audit, compatibility, performance, reliability/security, CI and UI polish work included in the release candidate.
- [x] Version metadata updated to `2.8.0` in `package.json` and `package-lock.json`.
- [x] Existing repository deployment workflow retained; no replacement repository or hosting provider introduced.
- [x] Existing visual redesign and local-first project workflow preserved.
- [x] Local AI model execution/download remains deferred; no paid API is required for core local workflows.

## Automated checks in this archive
- [ ] Run `npm ci` in a network-enabled environment.
- [ ] Run `npm test` and record the exact result.
- [ ] Run `npm run check:syntax`.
- [ ] Run `npm run build`; inspect the generated `dist/` output.
- [ ] Validate manifest, service worker, asset paths and GitHub Pages base path from the built output.
- [ ] Push to the existing repository and verify the GitHub Actions workflow run.

## Required manual release gates
- [ ] Test Chrome/Chromium, Firefox and Safari/WebKit on supported versions.
- [ ] Test Android and iOS touch, viewport, install and offline behavior.
- [ ] Verify microphone permission denial, device changes, backgrounding and AudioContext interruption.
- [ ] Record, edit, save, reopen and export a representative long project; verify the exported files in independent players.
- [ ] Exercise backup/restore, corrupted imports, storage quota pressure and crash recovery.
- [ ] Review plugin permissions and test hostile/malformed plugin inputs in a controlled environment.
- [ ] Perform keyboard-only, screen-reader, zoom and forced-colors accessibility checks.
- [ ] Verify the deployed site URL, deep links, refresh behavior, PWA install and offline fallback.

## Release decision
**Status: Release candidate — not production-certified.** Do not announce full production readiness until the unchecked build, remote CI, deployment and manual device/audio/security gates have been completed.
