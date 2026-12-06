# Technical Debt (Phase 3)

## Architecture / code quality
- **God file:** `src/app.js` 2,432 lines, 63 module-level state vars, 142 listeners. Persistence logic (`serializeProject`, `projectSignature`, `openProject`) is untestable inside it. Extract in this order: project lifecycle -> lyrics UI -> export UI -> mixer UI -> recording.
- **Duplicated serialization shapes:** `serializeProject`, `projectSignature`, `buildProjectZip`, `readProjectZip`, `openProject`, `validateProjectRecord` each enumerate fields by hand; adding a field means editing six places (this caused the `lineChords` loss). Introduce one schema module with `serialize/deserialize/validate/signature`.
- **Duplicated ZIP reader** in `backup.js` and `projectZip.js` (STORE only, no CRC, no zip64).
- **Undo covers only per-track scalars** (offset/trim/gain/pan/mute/solo/fades): not split/delete/add, lyrics, MIDI, buses, effects.
- **Mixer graph rebuilt per play, never torn down**; no generation token for async `playFrom`.
- **Lyrics model:** `lineChords` keyed by line index, so editing lines shifts chords.
- **Display vs data transpose** both bound to the same buttons (strip display var + permanent chord mutation).
- **Dead code:** `audio/pitch.js`, `utils/formatTime.js`, `onResetClip` path in `mixerPro.js`, duplicate `keyInput`/`chordsInput` assignments in `openProject`.
- **Native `prompt()`** for chord entry (poor on mobile/PWA).
- **Version drift:** package 2.0.0, app-info 2.0.0, SW cache `v2.2.0` (manual bump), deploy README says "phase 11".

## Dependencies / build
- Only devDependency: vite. ESLint/Playwright configs reference packages not in `package.json` ("NOT YET RUN" comments). e2e spec stale. No CI test step (deploy.yml runs `npm ci` + build only).
- Vendored `lamejs` (LGPL) with no LICENSE/NOTICE; repo has no LICENSE. It is in the **static** import graph (main bundle), contradicting README's lazy-load claim *(build unverified)*.
- `sourcemap: true` publishes sources. No CSP, no manual chunking.
- Working tree has uncommitted Phase 2 changes.

## Tests
81 tests pass but cover persistence/MIDI/Hub/tokens only. Zero tests for mixer, effects/worklets, exporters, ZIP, lyrics, timeline, plugins, SW, AI, recorder, autosave. Highest-value additions: schema round-trip, noise-gate stereo, `playFrom` race, plugin-disable, IDB size-limit.

## Error handling
Autosave timer calls async `saveNow()` without catch; SW registration `.catch(()=>{})`; recorder has no `onerror`, `stop()` can hang if `onstop` never fires; version restore has no catch; backup import has no per-project isolation.

## Update after Phase 3 Prompt 02
Resolved: lineChords missing from the six hand-maintained field lists (lyrics now serialize through one `LyricsDoc.toJSON()/loadState()`; the same single-schema approach is still recommended for the rest of the project record); un-importable persistence logic for lyrics/autosave/restore (now in tested modules: `autosave.js`, `saveErrors.js`, `versionRestore.js`); autosave error model; non-atomic project open (`prepareProject`/`commitProject`).
New/remaining: `app.js` is now 2,614 lines (+182 for the staged open/restore and save-status wiring), so extracting project lifecycle remains the top refactor; `openDb()` connection leak; `describeSkippedEffects` dedupe lives in `app.js`; Node tests stub `OfflineAudioContext` (real-engine coverage is only in the manual browser script, which is not in CI).

## Update after Phase 3 Prompt 03
Resolved: all audio inside one record (now chunked assets with references); full rewrite of unchanged audio on every save; N full copies per version; per-call IndexedDB connection leak; silent 32-bit ZIP wraparound; whole-file `arrayBuffer()` import; backup loading every project into memory; all-or-nothing import/backup restore.
New/remaining: `app.js` is now 2,676 lines (+62: Storage panel/maintenance wiring), so extracting project lifecycle and storage UI is still the top refactor; the Node tests depend on a hand-written in-memory IndexedDB (`tests/helpers/memoryIdb.js`) whose fidelity is only cross-checked by the manual browser scripts, which are not in CI; the asset registry still keeps one Blob per loaded asset in memory; chunk writes use relaxed durability (only the commit is `strict`); the `byAsset`/`byStorage` index creation scans legacy records once during the v4 upgrade.
Correction: the earlier statement that Chromium rejects records of 128 MB or more is true only for ephemeral/private profiles (see PHASE_3_PROMPT_03_REPORT.md section 0).

## Update after Phase 3 Prompt 03.1
Resolved: committed-asset identity was only a size comparison (same id + same size + different bytes was silently accepted). Now two-phase (check every committed id, then stage), fingerprint = (size, CRC-32), per-Blob fingerprint cache, store-hydrated entries trusted, claimed checksums never trusted, reject by default / remap for imports.
Remaining: CRC-32 is not collision-resistant against a deliberate attacker; `ArrayBuffer` sources are re-hashed on every save; the verification scripts that cross-check the in-memory IndexedDB against real IndexedDB are not run by any CI; the Prompt 03 report once described a modified test script as unchanged (corrected).

## Phase 4 Prompt 01 update
- Fixed same-pitch overlapping voice ownership in synth presets and sampler by tracking FIFO voice queues rather than one voice per MIDI pitch.
- MIDI recorder now queues overlapping same-pitch note-ons instead of replacing the prior open note.
- Piano Roll pointer/touch input and local editing history were added; browser/device-level gesture behavior still needs manual verification.
- New SMF codec covers Type 0/1 common note, tempo, meter, program, CC and pitch-bend events. SMPTE timing, full tempo maps, SysEx and some pressure/meta events remain unsupported or warned.
- Expression metadata/SMF roundtrip does not yet equal a full continuous automation lane or guaranteed instrument modulation mapping.
- The app remains a no-dependency Web Audio synth/sampler; no factory multisample library was introduced.
