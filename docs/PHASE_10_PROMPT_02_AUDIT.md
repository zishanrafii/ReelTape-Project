# Phase 10 Prompt 02 — Cross-platform Compatibility

**Base:** `ReelTape_Phase10_Prompt01_Full_System_Audit_Complete.zip`
**Scope:** browser/OS identification, live capability detection, graceful optional-feature reporting, and cross-platform compatibility guidance.

## Implementation

- Added `src/platform/compatibility.js`, a dependency-free runtime capability report.
- Detects browser family and OS from user-agent/platform hints, including iPadOS desktop-mode identification where `MacIntel` reports multiple touch points.
- Reports Web Audio, OfflineAudioContext, microphone permission API, MediaRecorder audio, WebM video encoding, IndexedDB, storage persistence/quota, service worker, Web MIDI, screen wake lock, File System Access API and touch support.
- Added a compatibility panel to the existing Project view with a refresh action. It uses existing panel/badge styles and leaves all CSS files untouched.
- Capability reporting is advisory: browser API exposure does not prove hardware, codec, permission or OS behavior. Optional capabilities do not gate core DAW use.
- Service-worker cache version bumped to `reeltape-v2.32.0`.

## Compatibility matrix / confidence

| Environment | Assessment | Evidence / caveat |
|---|---|---|
| Chromium desktop (Windows/macOS/Linux) | Expected broadest support | Runtime feature detection; not physically tested in this environment |
| Chromium Android | Touch/audio APIs commonly available | Microphone, storage pressure, backgrounding and codec behavior require device tests |
| Safari macOS | Core Web Audio expected; optional APIs vary | MediaRecorder codecs, MIDI, File System Access and wake lock must be checked on the actual Safari version |
| Safari iOS/iPadOS | Core browser audio is conditional on platform policies | Recording lifecycle, PWA install, background suspension and touch interactions require device tests |
| Firefox desktop/Android | Core audio/storage expected; optional APIs vary | Web MIDI, MediaRecorder MIME support and service worker behavior are feature-detected |
| Linux desktop | Browser-dependent | Audio device permissions, PulseAudio/PipeWire and hardware MIDI require host validation |

No browser/OS pair is certified by this prompt. The new panel reports the current runtime's exposed APIs and explicitly states this limitation.

## Release risks carried forward

- Permission prompts, actual microphone availability, device switching and long recording sessions are not simulated by API detection.
- Browser MIME support checks do not guarantee successful full-length encoding or playback.
- iOS background audio and PWA lifecycle remain device-level release gates.
- Web MIDI is optional and commonly unavailable on iOS; on-screen MIDI remains the fallback.
- Native VST/AU is not supported; browser plugin support remains separate.

## Verification

- Automated suite and syntax checks are run for this prompt and recorded in `PHASE_10_PROMPT_02_REPORT.md`.
- No browser binaries or physical devices were available for cross-browser/device QA.
- Production build may remain blocked if Vite dependencies are not installed; do not claim build success without a successful build log.
