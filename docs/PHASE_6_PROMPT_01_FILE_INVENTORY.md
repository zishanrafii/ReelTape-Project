# Phase 6 Prompt 01 — File Inventory

## Modified
- `src/mixer/track.js` — persisted `sendModes` state; legacy normalization.
- `src/mixer/bus.js` — persistent bus volume automation lane and legacy restoration.
- `src/mixer/mixer.js` — shared send-mode resolver; pre/post taps; bus automation scheduling for live/offline; routing validation and repair.
- `src/app.js` — Pre/Post selector for each aux send; playback graph rebuild when tap mode changes; bus rename and automation-write controls; routing repair warning.
- `public/service-worker.js` — cache version `reeltape-v2.12.0`.
- `tests/mixerEffectsStudio.test.js` — cache version and UI wiring regression assertions.
- `docs/TEST_RESULTS.md` — latest verification record.
- `tests/midiLyricsAiStudio.test.js`, `tests/phase6MobilePolish.test.js`, `tests/neonRedesign.test.js`, `tests/recordingTimelineStudio.test.js`, `tests/mixerEffectsStudio.test.js` — cache-version regression assertions updated to v2.12.0.
- `docs/FEATURE_STATUS.md` — Phase 6 Prompt 01 progress status.

## Added
- `tests/mixerRouting.test.js` — legacy defaults, send-mode persistence/normalization, bus automation persistence/live scheduling, routing validation and repair tests.
- `docs/PHASE_6_PROMPT_01_AUDIT.md` — initial architecture audit and remaining gaps.
- `docs/PHASE_6_PROMPT_01_REPORT.md` — implementation and verification report.
- `docs/PHASE_6_PROMPT_01_FILE_INVENTORY.md` — this inventory.

## Unchanged
- All files under `src/css/`.
- Existing project schema version and `.rtzip` format; bus automation is additive JSON metadata with legacy defaults.
- Existing AI model/runtime integration; local AI remains postponed.

## Regression guard updates
- `tests/midiLyricsAiStudio.test.js` — expects the new service-worker cache generation.
- `tests/neonRedesign.test.js` — expects the new service-worker cache generation.
- `tests/phase6MobilePolish.test.js` — expects the new service-worker cache generation.
- `tests/recordingTimelineStudio.test.js` — expects the new service-worker cache generation.
