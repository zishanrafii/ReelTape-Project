# Phase 4 Prompt 01 — MIDI & Instrument Audit

## Starting point

- Project: `ReelTape_Project_phase6_mobile_final.zip`
- Baseline automated suite: **262/262 passed** before edits.
- UI constraint: retain the Phase 6 design. No CSS redesign was performed; functional MIDI controls were added to the existing MIDI Studio panel.

## Current architecture

- `src/midi/midiClip.js`: beat-based clip/note model.
- `src/midi/pianoRoll.js`: canvas Piano Roll, mouse editing, note draw/move/resize/erase, velocity lane and playhead.
- `src/midi/midiEngine.js`: live recording, clip playback scheduling and OfflineAudioContext bounce.
- `src/midi/instruments.js`: native Web Audio subtractive/additive voice patches and ADSR envelopes.
- `src/midi/sampler.js`: user-loaded AudioBuffer sampler with pitch-based playback-rate conversion.
- `src/midi/drumMachine.js`: synthesized drum voices and lookahead step sequencer.
- `src/midi/midiState.js`: optional `project.midi` serializer/deserializer.
- `src/app.js`: MIDI Studio lifecycle, mixer routing, autosave integration, MIDI keyboard and UI bindings.
- `src/export/projectZip.js`, `src/storage/*`: `.rtzip`, IndexedDB, version snapshots and immutable chunked audio storage.

## Feature inventory at baseline

| Area | Baseline status | Finding |
|---|---|---|
| Piano Roll | Partial / working | Canvas note draw, move, resize, erase, snap, playhead and velocity lane existed. No multi-note selection, clipboard, or editor-local undo/redo. Pointer/touch editing was not unified. |
| MIDI note model | Partial / working | Pitch, velocity, start beat and duration persisted. Channel and expression metadata were not represented consistently. |
| Recording | Partial | MIDI recorder converted note-on/off pairs to beat notes, but one open-note record per pitch meant overlapping repeated pitches could overwrite each other. |
| Playback | Working with reliability gap | Lookahead scheduling fed Web Audio instruments. Same-pitch active voices were stored in a single Map slot, so overlapping notes could release the wrong voice. Note-off timers were not centrally cancelled on stop. |
| Synthesizers | Working | Native oscillator/filter/gain voices with ADSR and preset patches. No large instrument dependency. Patch options were accepted by the synth factory but not surfaced/persisted as clip settings. |
| Sampler | Working, limited | User sample decode and pitch transposition worked. Only whole-buffer playback region was exposed; same-pitch overlapping voices could overwrite one another. |
| Drum machine | Working, limited | Synthesized kick/snare/hat/percussion and lookahead pattern playback existed. Pattern steps were boolean with fixed velocity. |
| Standard MIDI File | Missing | No SMF Type 0/1 codec or MIDI Studio import/export controls were present. |
| Persistence | Working | Optional `project.midi` already serialized clips, drum pattern and sampler audio; `.rtzip`, version and project flows already include project data. Existing legacy projects omit `midi` safely. |
| Undo/redo | Partial | Application-level undo existed for project edits; Piano Roll note edits were not integrated with a local history/clipboard workflow. |
| Mobile | Partial | Responsive UI existed, but Piano Roll editing was mouse-event-based rather than pointer-event-based. |

## Implemented in this task

1. FIFO voice queues for repeated same-pitch notes in all built-in synth presets and the sampler; fixed a seconds-vs-milliseconds cleanup delay that could retain finished synth nodes for minutes.
2. FIFO recording queues for overlapping same-pitch MIDI input.
3. Explicit cancellation of scheduled note-off timers when a clip player stops; callbacks are tied to the instrument instance that scheduled them.
4. Clip helpers for quantize, humanize, transpose, duplicate and split; note fields are validated and channel metadata is retained.
5. Piano Roll multi-selection (Shift-click), multi-note move, copy/paste/delete, editor-local undo/redo, and pointer events for mouse/touch input.
6. Standard MIDI File Type 0/1 import/export, including note timing, velocity, channels, tempo, time signature, program changes, CC and pitch-bend events. Unsupported SysEx and unsupported meta/channel events are reported as warnings.
7. Drum step velocities with legacy defaults when older patterns are restored.
8. Sampler start/end region controls and persistence; per-clip synth waveform/filter/ADSR options are saved in MIDI clip metadata and applied to live playback/bounce.
9. MIDI Studio import/export controls added without changing the existing visual design system or CSS.

## Compatibility and risks

- No IndexedDB schema version change.
- `project.midi` remains optional; older projects deserialize to defaults.
- New note channel/expression fields and sampler/synth settings are additive JSON metadata.
- Existing audio chunk store, asset identity checks, project migration and `.rtzip` container code were not changed.
- Type 0 is a single-track format; same-channel clips with conflicting program changes cannot retain independent simultaneous instrument identities. Type 1 is preferred for multi-clip export.
- SMF timing is PPQ beat-based. SMPTE division is rejected with an explicit error.
- Imported SysEx and unsupported events are skipped with warnings, not silently claimed as preserved.

## Prioritized remaining work

- Browser-level MIDI hardware, actual sound output and mobile touch verification.
- More complete expression automation lane (CC, channel pressure, poly aftertouch) with playback automation scheduling.
- Tempo-map support (multiple tempo changes per file) and richer SMF metadata roundtrip.
- Additional sample-zone and multi-sample mapping.
- Full plugin instrument preset UI and patch browser.


## Final verification

- Full Node test suite: **275 passed, 0 failed**.
- Syntax: **148 JavaScript/MJS files checked, 0 failures**.
- Production build: blocked because `vite` is not installed (`vite: not found`); no dependency download was attempted.
- Playwright package is not installed. A headless Chromium static smoke attempt timed out without producing DOM output, so browser verification is **not verified**.
- Real audio output, external MIDI hardware and physical mobile devices were not tested.
- Release metadata: package/app `2.7.0`; service worker `reeltape-v2.10.0`.
