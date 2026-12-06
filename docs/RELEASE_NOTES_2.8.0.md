# ReelTape 2.8.0 — Release Candidate Notes

## Highlights
- Browser and device capability reporting for core Web Audio, recording, storage and optional browser APIs.
- Adaptive meter/automation refresh cadence to reduce unnecessary idle updates.
- Resource limits for ZIP/project import processing.
- Automated regression and syntax-check commands integrated into GitHub Actions.
- Responsive and touch-oriented UI polish while preserving the existing visual design.

## Compatibility and limitations
- Optional APIs such as Web MIDI, Wake Lock and File System Access remain browser-dependent; missing support should not disable core studio functions.
- Browser capability detection is not a certification of real-device behavior.
- Cloud accounts/collaboration and native VST/AU hosting are not represented as production-ready capabilities.
- Local neural model execution and large model downloads remain deferred.

## Verification caveats
The release archive still requires a network-enabled `npm ci` and production build, a remote GitHub Actions run, and the manual browser/device/audio/security checks in `docs/RELEASE_CHECKLIST.md`.
