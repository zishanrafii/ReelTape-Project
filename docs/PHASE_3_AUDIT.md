# ReelTape Phase 3: Technical Audit

Scope: Phase 2 ZIP, inspected as shipped. Evidence is the source plus real Chromium 157 runs (see TEST_RESULTS.md). **No source files were modified.** Claims marked *(static)* come from code reading only; everything else was reproduced.

## 1. Architecture report (Deliverable 1)
- **Stack:** plain ES modules (no framework), Vite 5 as only devDependency, vanilla DOM, PWA (service worker in `public/`). 106 modules, ~12k LOC (+15.5k vendored lamejs). No TypeScript. Import graph clean: 0 broken imports, 0 cycles.
- **Layers:** `audio/` (AudioEngine: AudioContext + live input chain), `mixer/` (Mixer/Track/Bus/Automation/Meter), `effects/` (20 registry effects, 2 AudioWorklet DSPs), `recording/` (MediaRecorder takes, punch, metronome), `midi/` (engine, piano roll, drum, sampler, instruments), `lyrics/`, `timeline/`, `storage/` (IndexedDB v3: `projects`, `versions`, `projectMeta`), `export/` (WAV, lamejs MP3, MediaRecorder OGG/WEBM/AAC, hand-written ZIP, stems, video), `plugins/` (manager, 3 adapters, Worker/Worklet sandboxes), `ai/`, `ui/`, `mobile/`.
- **Data flow:** mic -> inputGain -> live FX chain (EQ/comp/reverb/delay/mod) -> MediaStreamDestination -> MediaRecorder -> Blob -> decoded AudioBuffer -> `Track` (asset registry keyed by buffer) -> Mixer graph rebuilt on every `playFrom()` (source -> inputGain -> inserts -> fader -> pan -> outGain -> bus/master, sends to aux). Offline export re-builds the same graph in an OfflineAudioContext. Persistence: `serializeProject()` (in `app.js`) -> **one IndexedDB record containing all audio ArrayBuffers** -> autosave every 20 s if signature changed; version snapshot every 5 min (max 20, each a full copy).
- **Central problem:** `src/app.js` is 2,432 lines / 111 KB, 51 imports, 63 top-level state variables, 142 listeners, and owns bootstrap, recording, mixer UI, FX, lyrics, export, project lifecycle, undo, and MIDI glue. `serializeProject`, `projectSignature`, `openProject` cannot be unit-tested (not importable), which is how the chord-persistence bug survived 81 passing tests.

## 2. What is better than expected
Honest stubs (AI placeholders return `available:false`; FLAC visibly disabled); correct HTML escaping at all sinks reviewed; per-track failure isolation on project open; id-collision-safe import; atomic project+summary transactions; DB v2->v3 migration present; WAV/ZIP/MP3 outputs validated by external tools; AudioWorklet sandbox genuinely isolated; analyzers accurate on synthetic input.

## 3. Top findings (full list in DEVELOPMENT_BACKLOG.md)
1. **Projects with >=128 MB audio cannot be saved** (single IDB record; fails with a cryptic `InvalidStateError`). Derived audio (bounces, punch, mastering, merges) is stored as 16-bit WAV (~11.5 MB/min/stereo track), so ~11 min of such audio hits the wall. Autosave failures are unhandled promise rejections with no user feedback; no `storage.persist()`, no quota handling.
2. **Inline chords never persist** (not in `serializeProject`, signature, zip, or `openProject`) **and the first chord on a line cannot be placed** (TypeError). "Reading mode" re-parses text and wipes all timestamps/chords.
3. **Plugin disabled/missing => project cannot play or export** (any unknown insert type rejects).
4. **Audio engine defects:** stereo noise gate, concurrent `playFrom` double playback, effect LFO/graph leak per Play, fades ignored in live playback (and no fade UI), dead Pitch slider.
5. **Security:** Worker plugin sandbox is not isolating; custom-module plugins are full-trust `import()`; imported project JSON is mass-assigned onto Tracks with no clamping (gain 1e6 accepted); no CSP.
6. **Mobile:** no AudioContext interruption handling; recording is a single in-memory MediaRecorder blob (no timeslice) so a killed tab loses the take.

## 4. Feature claims vs reality
README "Fully implemented" is overstated for: **fades** (model + export only), **tape-style pitch shift** (dead control), **reverb/delay** (record-time only, baked into takes; not available as mixer inserts/aux returns), **inline chord editor** (broken + not persisted), **plugin sandboxing** (see E6). See FEATURE_STATUS.md.

## 5. Modified files
Added only: `docs/PHASE_3_AUDIT.md`, `FEATURE_STATUS.md`, `TECHNICAL_DEBT.md`, `DEVELOPMENT_BACKLOG.md`, `TEST_RESULTS.md`, `docs/validation/phase3/*`. No `src/`, `tests/`, config, or data file changed. Working tree was already dirty (uncommitted Phase 2 edits per `git status`); commit that baseline before Phase 3 work.

## 6. Remaining blockers
npm registry access (to run `npm ci`, `vite build`, ESLint, Playwright Test); Firefox/Safari builds; real Android/iOS devices; mic hardware for latency; production bundle measurement.

---
> **Correction (Phase 3 Prompt 03):** finding 1 above ("projects with >=128 MB audio cannot be saved") and experiment U5 are accurate only for an *ephemeral (incognito-style) browser profile*, which the audit harness used. On a normal persistent profile the same Chromium 157 saved single records of 512 MB without error. The failure seen in the audit was a storage cap in the ephemeral profile (the `InvalidStateError` was the old code touching an already-aborted transaction). The storage redesign remains justified by write amplification, version bloat, atomicity and integrity (see `PHASE_3_PROMPT_03_REPORT.md`), but there was no universal 128 MB record limit.
