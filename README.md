# Reeltape — Browser Recording Studio (PWA)

A modular, installable, offline-capable multi-track recording studio that
runs entirely in the browser. No backend, no account, no upload — your
audio never leaves your device.

This is a rebuild of the original single-file Reeltape prototype as a real
modular project, with a genuine PWA shell (manifest, service worker,
offline caching, install prompt) and a much larger feature set (mixer
console, timeline, undo/redo, project save/load, more export formats).

---

## 1. What's real vs. what's roadmap

Everything described below actually works as implemented — this section
exists so you know exactly what you're getting, especially for the items
that sound like they need heavyweight tech:

**Fully implemented, real code:**
Recording, pause/resume, punch recording, metronome + count-in, live
waveform + VU meter, input gain, multi-track mixer (volume/pan/mute/solo),
drag-and-drop timeline with snap-to-beat, split/merge clips, trim,
fades, normalize, EQ/compressor/limiter/reverb/delay/chorus/flanger/
phaser/saturation/stereo-width (all real Web Audio nodes), tape-style
pitch shift, background track import, lyrics viewer with auto-scroll,
tap-to-timestamp sync (line-level and word-level), animated word-by-word
karaoke sweep highlight, chord display + transpose, an inline chord
editor (chords pinned to a character position on any line, with an
auto-fill hook into the real chord-detection analyzer), `.lrc` import/
export (including the word-tag "enhanced LRC" form), teleprompter mode
(with mirror flip) and singer mode (fullscreen current/next-line view,
with screen wake-lock where supported), BPM/key/chord detection (real
chroma-based analysis, see below), take manager, undo/redo, project
save/open (IndexedDB) with autosave, WAV export (hand-written PCM
encoder) and OGG/WEBM export (real MediaRecorder re-encode), keyboard
shortcuts, dark/light themes, full offline install as a PWA, and a
plugin architecture for effects/instruments/themes with two real
sandboxing mechanisms (AudioWorklet + Web Worker — see §1's Phase 11
entry above for exactly what is and isn't sandboxed).

**Roadmap / honestly not implemented, and why:**
- **FLAC export** (and AAC on browsers that cannot record `audio/mp4`) —
  the browser has no built-in FLAC encoder. Doing it for real means bundling
  an encoder library (e.g. a WASM FLAC encoder). See §6 below for how to wire
  one in. The FLAC button is visibly disabled rather than silently exporting
  a relabeled WAV. **MP3 export is implemented** (real LAME-derived encoding
  via the vendored `lamejs`, `src/export/mp3.js`); **AAC** is offered only
  where `MediaRecorder` supports `audio/mp4` (feature-detected at runtime).
- **AI Noise Cleaner / AI Voice Enhancement / Stem Separation / Harmony
  Generator** — genuine versions of these need a trained model (e.g. a
  TensorFlow.js or ONNX model shipped with the app). Nothing in the Web
  Audio API does this natively, so faking it with a simple filter would be
  misleading. These buttons are disabled with a note in the AI Studio tab.
- **BPM / Key / Chord Detection** are implemented, but as real (if
  approximate) signal-analysis estimates — autocorrelation for BPM, and
  chroma-vector template matching for key/chords — labelled as estimates
  in the UI, not certified/ML detectors. Chord detection in particular
  tracks simple triadic material well but won't reliably catch 7th/
  extended chords or dense mixes; that limitation is surfaced in its
  result, not hidden.

Nothing above is stubbed to *look* functional and silently do nothing —
disabled controls say so, and the README says so too.

### Phase 1 — Core DAW timeline (added on top of the above)

All real, all non-destructive (nothing here ever writes into the original
recorded AudioBuffer except Punch Record, which explicitly replaces only
the punched window and does so by producing a new buffer):

- **Lanes** (`src/timeline/lanes.js`) — every clip has a `laneId`; several
  clips can share one lane/row. New takes still get their own lane by
  default, same as before.
- **Real bars & beats ruler** (`src/timeline/ruler.js`) — actual
  seconds↔beats↔bars conversion at the current BPM, not a decorative strip.
- **Ripple editing** (`src/timeline/ripple.js`) — toggle "🌊 Ripple" and
  moving/trimming/deleting a clip shifts every later clip on the same lane
  by the same amount.
- **Multi clip selection, copy/paste/duplicate** (`src/timeline/
  clipboard.js`) — cmd/ctrl-click to multi-select; copies share the
  original AudioBuffer by reference (no re-encoding).
- **Quantize** (`src/timeline/quantize.js`) — one-shot snap of selected
  clip start times to the nearest beat, distinct from live snap-while-
  dragging.
- **Loop region** — also doubles as the **punch in/out** window: arm
  "🎯 Punch Record" over a selected clip and only the audio inside the loop
  region is spliced into that clip via the existing `punchSplice()` helper.
- **Track color / lock / hide** — per-lane; locked lanes hide their drag
  and trim handles entirely rather than silently ignoring input.
- **Track Groups and Track Folders share one mechanism** (`TrackGroup` in
  `lanes.js`): grouping selected clips' lanes gives you both collective
  mute/lock/color (the "group" behaviour) and a collapsible header that
  hides member rows (the "folder" behaviour) — the same way Logic Pro's
  Track Stacks work. This is a deliberate scope merge, not two
  half-built features.
- **Zoom** — horizontal (pxPerSecond, existing) and a separate vertical
  waveform-height zoom slider.
- **Clip edge trim handles** — drag a clip's left/right edge directly
  instead of only the previous prompt()-based trim (which Take Manager
  still also offers).

**Not attempted in Phase 1, on purpose:** true nested audio-in-audio
"Track Folders" that route a whole sub-mix through one folder fader would
need a real audio-graph bus per folder — that's Phase 2 (Mixer) territory,
so it's left there rather than half-implemented here.

### Phase 2 — Professional Mixer (`src/mixer/`)

- **Buses** (`bus.js`) — Group buses (route a track's main signal instead
  of straight to master) and Aux/FX-send buses (post-fader sends), managed
  from the Mixer tab's "Buses" panel. Each has its own fader, mute/solo,
  meter, and insert-FX slot (see Phase 3).
- **Routing** (`mixer.js`) — every track: input gain → insert chain →
  fader → pan → output gain → bus/master, plus independent send levels to
  any aux bus. The exact same routing (minus live metering) runs in the
  offline mixdown renderer, so exports match what you hear.
- **Automation** (`automation.js`) — non-destructive volume/pan breakpoint
  lanes, scheduled as real `AudioParam` ramps at playback time. Toggle a
  track's "Automation" button, hit play, and move the fader/pan — it
  writes points at the current playhead position live.
- **Metering** (`meter.js`, `ui/mixerPro.js`) — real per-channel peak/RMS
  meters, a latching clip LED, stereo phase correlation, and a rolling-RMS
  loudness estimate labelled "LUFS (approx.)" since it isn't a certified
  K-weighted broadcast LUFS meter.

### Phase 3 — Studio Effects (`src/effects/`)

18 insertable effects, each with real-time adjustable params and presets,
built from native Web Audio nodes (BiquadFilter/DynamicsCompressor/
WaveShaper/DelayNode/ChannelSplitter+Merger) except two that genuinely
need per-sample control an AudioWorklet:

- **EQ** (`eq.js`) — 4-band fully Parametric EQ (+ hi/lo-pass) and a
  10-band Graphic EQ.
- **Dynamics** (`dynamics.js`) — Compressor, 3-band Multiband Compressor
  (complementary-crossover split), Limiter, Noise Gate / Gate (see below),
  and a De-Esser (fast compressor on just the sibilant band).
- **Colour** (`colour.js`) — Saturation, Tube Emulator, Tape Emulator
  (with wow/flutter), Exciter (harmonic generation on the high band only),
  Distortion, and Bitcrusher (see below).
- **Modulation** (`modulation.js`) — Chorus (2-voice), Flanger, Phaser
  (real 6-stage allpass cascade), Vibrato, Tremolo.
- **Spatial** (`spatial.js`) — Stereo Widener via genuine mid/side
  processing (not a pan trick).
- **AudioWorklet DSP** (`dsp-processor.js` + `worklets.js`) — Noise Gate
  and Bitcrusher need real per-sample logic (a level-follower, and
  bit/sample-rate reduction) that the native node graph can't express, so
  they run as `AudioWorkletProcessor`s, loaded once per `AudioContext`
  (including the offline one used for mixdown/export).

Any track or bus gets its own effect chain via the strip's **FX** button,
which opens the FX Rack panel (add/reorder/bypass/remove, generic
per-effect sliders driven by each effect's `paramSchema`, plus presets).
Insert descriptors (`{type, params, bypassed}`) are plain, serializable
state on the Track/Bus — the actual audio nodes are rebuilt from them each
time playback starts or a mixdown renders, same pattern as automation.

**Known rough edge:** the FX Rack's preset dropdown reads presets off the
*live* effect instance, so it's only populated while that track/bus has
played at least once in the current session — cosmetic, not a functional
bug (params/bypass work regardless).

### Phase 6 — Lyrics Studio upgrade (`src/lyrics/`)

- **Word-by-word karaoke** (`lyrics.js`'s `WordTimestampTagger`,
  `karaoke.js`) — an optional finer-grained tagging pass on top of the
  original line-level tagger: tap through each word, and tagged lines
  render an animated sweep-fill highlight (via a `--word-progress` CSS
  variable updated every frame) instead of just a whole-line highlight.
  Lines without word tags keep working exactly as before.
- **Inline chord editor** (`chordEditor.js`) — chords can now be pinned to
  a specific character position on any lyric line (click a line to place
  one, click a chord to edit/remove it), independent of the original
  single whole-song "chords line" field, which is unchanged. Transposing
  shifts both systems together.
- **Chord-detection integration hook** (`chordDetectionBridge.js`) — an
  "Auto-fill from audio" button feeds the mixdown into the existing real
  chord detector (`ai/chordDetection.js`) and places its results onto
  whichever lyric lines have been timestamp-tagged. It only works on
  tagged lines and says so plainly if nothing is tagged yet or detection
  is inconclusive, rather than guessing.
- **`.lrc` import/export** (`lrc.js`) — standard `[mm:ss.xx]` line tags,
  plus the "enhanced LRC" `<mm:ss.xx>` word-tag form so karaoke timing
  round-trips through a `.lrc` file.
- **Teleprompter mode** — unchanged auto-scroll/font-size behavior, plus a
  new mirror-flip toggle for teleprompter glass rigs.
- **Singer mode** (`singerMode.js`) — a distraction-free fullscreen view
  showing just the current line (large) and next line (dimmed). Uses the
  real Fullscreen and Screen Wake Lock APIs where the browser supports
  them, and tells you plainly (rather than pretending) when it doesn't.

### Phase 7 — Export (`src/export/`)

- **Stems export** (`stems.js`) — every track bounced *alone* (its own
  gain/pan/trim, nobody else's, via a dedicated `OfflineAudioContext`
  render), encoded in the chosen format, and bundled into one ZIP.
- **ZIP writer / reader** (`zipWriter.js`, used by `projectZip.js`) — a
  genuine, dependency-free ZIP implementation: real CRC-32, real local
  file headers, real central directory (STORE method — no compression,
  since audio data doesn't benefit from DEFLATE and a hand-rolled
  inflate/deflate is exactly the kind of "looks real but might silently
  corrupt data" risk this project avoids). No JSZip, no other library.
- **Project ZIP export/import** (`projectZip.js`) — packs `project.json`
  (mix/timeline/lyrics/MIDI metadata, creation/update timestamps, favourite
  state and project summary) plus every track's audio into a portable `.rtzip`
  file. Recorded/imported audio is stored byte-for-byte (no re-encoding); audio
  created inside Reeltape (MIDI/drum bounce, mastering, merge, edited audio) is
  stored as 16-bit WAV. Clips that share audio (e.g. after a split) share one
  file. Re-import it from the Projects tab and the whole project is reconstructed.
  The reader validates ZIP directory counts, local headers, duplicate/unsafe
  paths, manifest shape and CRC-32. Older `.rtzip` files and older saved projects
  still open. Implementation: `src/export/projectZip.js` and `src/export/zipReader.js`.
- **Video export** (`videoExport.js`) — a real WEBM video: an animated
  waveform is actually drawn frame-by-frame to a `<canvas>`, captured as a
  video track (`captureStream`), and muxed with the actual mixdown audio
  via `MediaRecorder` — genuinely synchronized because both are recorded
  from the same live playback, not a still image relabeled `.mp4`.
- **MP3 export, for real** (`mp3.js`, `src/vendor/lamejs.js`) — this build
  environment has no network access to `npm install` a codec library, so
  MP3 stayed disabled through Phase 7's initial build. The project owner
  then supplied the actual `lamejs` library file directly (a JS port of
  LAME, LGPL-licensed — copyright headers intact, vendored unmodified at
  `src/vendor/lamejs.js` with a small ESM `export default` shim appended).
  `mp3.js` feeds each channel's PCM samples through `lamejs.Mp3Encoder` in
  1152-sample MPEG granules, exactly per lamejs's own encoding contract.
  This was verified end to end before shipping: a 1-second 440Hz tone was
  encoded and checked with `ffprobe`/`ffmpeg` outside the app, confirming
  a real, valid, decodable MPEG-1 Layer III stream (128kbps, correct
  sample rate/channels) — not just "no errors thrown."
- **FLAC remains unimplemented, honestly.** No browser ships a FLAC
  encoder natively, and (unlike MP3) no FLAC library has been supplied to
  vendor in. A real implementation needs either a bundled codec library
  or a from-scratch rice-coded encoder — see §6 below for how to wire one
  in the same way `mp3.js` was, once such a file is available.
- **Native AAC export** — some browsers (Safari, notably) expose a real
  AAC encoder through `MediaRecorder`'s `audio/mp4` mime type. This is
  feature-detected at runtime and the AAC button is only enabled where
  it's genuinely available — never a relabeled WAV/WebM.

### Existing project-management foundation (`src/storage/`; shipped before the current Phase 8 roadmap)

- **Version history** (`projectStore.js`'s `versions` object store) — every
  5 minutes (`autosave.js`'s `saveVersionNow`), a full snapshot of the
  current project is written to a dedicated IndexedDB store, separate from
  the live "current" project record. Each project keeps its most recent 20
  snapshots (`pruneOldVersions`); older ones are dropped automatically so
  history doesn't grow without bound. Open a project's "🕒 History" entry
  in the Projects tab to browse and restore any snapshot.
- **Background save** (`autosave.js`) — in addition to the existing
  interval-based autosave, the project now also saves immediately on
  `visibilitychange` (tab hidden) and `pagehide` (navigating away/closing),
  so switching apps or closing the tab doesn't lose the last few seconds of
  work sitting between autosave ticks.
- **Favorites** (`setFavorite()`/`listFavoriteProjects()`) — a `favorite`
  boolean on each saved project; the Projects tab has an "All" / "★
  Favorites only" filter and a per-project star toggle.
- **Recent projects** (`listRecentProjects()`) — same store, just capped
  and sorted by `updatedAt`; deliberately not a separate secondary index,
  since re-sorting the full project list is cheap at the scale a single
  user's project list reaches. If that changes for you, add an IndexedDB
  index on `updatedAt` instead of re-sorting in JS.
- **Backup / Restore all projects** (`backup.js`) — bundles every saved
  project into one outer ZIP, where each project is itself a real,
  independently-valid `.rtzip` nested inside. Restoring validates the backup
  manifest, verifies each nested archive against its outer CRC-32, checks the
  project id against the manifest and restores projects independently. Existing
  projects with a matching id are overwritten, nothing is silently merged.
- **Import/Export single project file** — the `.rtzip` export/import is the
  portable unit used by the current Phase 8 Prompt 01 hardening and full backups.
- Local project creation, saving, history, backup and export still run entirely
  on IndexedDB and never require an account or subscription. Phase 8 Prompt 02
  adds a provider-neutral optional cloud-sync coordinator, SHA-256 project
  snapshots, revision-aware upload/download, a durable offline queue and
  conflict detection. No cloud provider, account system or backend is enabled
  by default; cloud transfer starts only when a configured adapter is supplied.
  Unchanged project snapshots are skipped; this is project-revision incremental
  sync, not yet binary chunk-level delta transfer.

### Phase 9 — Mobile Experience (`src/mobile/`)

All real touch handling — Pointer/Touch Events, no gesture library:

- **Pinch-zoom timeline** (`gestures.js`'s `attachPinchZoom`) — two-finger
  pinch on the Timeline calls the exact same `TimelineView.setZoom()` the
  toolbar's ➕/➖ buttons and the waveform-zoom slider use, so pinching,
  buttons, and slider always agree on `pxPerSecond`.
- **Swipe navigation** (`mobileNav.js`'s `initMobileSwipeTabs`) — a
  horizontal swipe on any tab's content steps to the previous/next tab,
  mirroring native paged apps. Swipes that start on an interactive node
  (a clip, a fader, a piano key, a floating panel, any input/button) are
  ignored, so it can never hijack an in-progress drag or edit.
- **Gesture-based clip editing** — clip drag/trim already had
  `touchstart`/`touchmove` handling from earlier phases (`ui/timeline.js`);
  Phase 9 adds the pinch-zoom layer on top without touching that code.
- **Floating Mixer + floating Piano panels** (`floatingPanel.js`) — a
  genuinely draggable (Pointer Events), collapsible, closable overlay
  panel class. The floating Mixer renders compact per-track strips
  (volume/mute/solo) that read and write the *same* `Track` objects as the
  full Mixer tab — moving a fader here updates the Mixer tab's own strip
  too, and vice versa. The floating Piano mounts a second
  `PianoKeyboardUI` wired to the exact same `handleLiveNoteOn`/
  `handleLiveNoteOff` path as the MIDI Studio tab's on-screen keyboard, so
  it plays the currently-selected instrument and still records into a MIDI
  clip if "Arm for recording" is on. Both panels are opened from the
  header (🎚︎ / 🎹︎) and stay usable while you're on the Timeline or any
  other tab.
- **Landscape/portrait responsive layout** (`css/mobile.css`) —
  `mobileNav.js`'s `bindOrientationClass()` keeps `is-landscape`/
  `is-portrait` classes on `<body>` in sync with the real viewport
  orientation (not just a width breakpoint), so the timeline gets a
  capped scroll height and the tab bar goes horizontally scrollable in
  landscape, and panels get tighter padding on small portrait phones.
- **Native-app feel** — `overscroll-behavior-y: contain`, no
  tap-highlight flash, no accidental text selection while dragging clips/
  faders/panels, and momentum scrolling scoped to scrollable panels only.

### Phase 10 — Performance (`src/workers/`, plus lazy-loading in `app.js`)

- **Waveform Web Worker + OffscreenCanvas** (`workers/waveformWorker.js`,
  `workers/waveformClient.js`) — clip thumbnails (Timeline) and take-list
  previews used to scan every sample of an `AudioBuffer` synchronously on
  the main thread, every single render. Now: where the browser supports
  `canvas.transferControlToOffscreen()`, the canvas is handed to a real
  Worker which does *both* the min/max peak scan *and* the 2D drawing —
  the main thread does zero waveform work. Where OffscreenCanvas isn't
  supported, it falls back to computing peaks on the Worker and painting
  them on the regular 2D canvas from the main thread (still off-thread for
  the expensive part); if Workers themselves are unavailable it falls back
  further to an inline synchronous computation, so drawing never silently
  fails. Peak results are cached per `(AudioBuffer, pixel width)` in a
  `WeakMap`, so dragging/trimming clips (which re-renders the timeline
  repeatedly) doesn't rescan unchanged clips — the cache entry is
  automatically freed once a track's buffer is no longer referenced.
- **Dynamic imports / code-split lazy loading** — the AI Studio module
  (`ui/aiStudio.js`), stem export (`export/stems.js`), waveform-video
  export (`export/videoExport.js`), and whole-library backup/restore
  (`storage/backup.js`) are no longer bundled into the app's initial
  download; each is fetched with `import()` only the first time its tab or
  button is actually used, and Vite emits them as separate chunks (visible
  in the build output as `aiStudio-*.js`, `stems-*.js`, etc.). MIDI Studio
  stays statically bundled on purpose — it's wired into Phase 9's floating
  Piano panel too, and several module-scope objects (`MidiRecorder`,
  `DrumPattern`) are constructed at load time, so splitting it out would
  need a larger structural change for a much smaller payoff than the four
  modules above.
- **Smooth 60 FPS UI: gated render loops** — the two shared `rAF` loops
  (`drawLoop` for the live waveform/VU meter, `meterLoop` for mixer
  metering) now check which tab is actually on screen (`isViewActive()`)
  before doing any canvas/DOM work for it, instead of repainting invisible
  canvases every frame regardless of which tab is open.
- **Memory** — the waveform peak cache uses a `WeakMap` specifically so it
  can never hold a buffer in memory after the track that owned it is gone.
  Exported-file object URLs (`export/exportManager.js`) already
  `revokeObjectURL()` shortly after triggering the download, verified
  still correct here — nothing in Phase 10 changed that path, just
  confirmed it isn't a leak.
- **Background rendering** — mixdown/stem/video rendering already ran on
  a separate `OfflineAudioContext` (not the realtime audio thread) since
  earlier phases; Phase 10 doesn't duplicate that, it's the audio-thread
  half of "background rendering" the export pipeline already had.

### Phase 11 — Plugin Architecture (`src/plugins/`)

- **Registry + lifecycle** (`plugins/pluginManager.js`) — a single
  `pluginManager` singleton every plugin goes through: `register()` →
  `activate()` → `deactivate()` → `unregister()`. Enable/disable state
  persists to `localStorage` so a plugin you disable stays disabled after
  a reload. Every transition fires a `change` event; `app.js` and the
  Plugin Manager tab both subscribe to it rather than polling.
- **Seven plugin types** (`plugins/adapters/*.js`) — Effect, Instrument,
  Theme, MIDI Processor, Analysis, Utility and UI Extension plugins each
  use a type-specific adapter/registry. Audio effects, instruments and themes
  integrate with the existing host registries; the other types expose their
  documented host workflows.
- **Real sandboxing, not a label** (`plugins/sandbox/*.js`) — effect
  plugins that need genuine per-sample DSP supply an `AudioWorkletProcessor`,
  loaded into the same isolated `AudioWorkletGlobalScope` Phase 3's own
  Noise Gate/Bitcrusher worklets use (no `window`/DOM access, browser-
  enforced). Instrument plugins that only need to *compute* something
  (e.g. a custom waveform's harmonic data) can do that inside a real Web
  Worker instead. Honesty note carried through in the code comments: the
  Worker sandbox covers computing patch data, not building the live
  AudioNode graph — Web Audio requires that on the context's own thread,
  same constraint every built-in instrument already has.
- **Loading custom plugins at runtime** (Plugin Manager tab) — two
  distinct paths, kept visually distinct in the UI rather than blurred
  together: pasting raw `AudioWorkletProcessor` source (genuinely
  sandboxed, loaded via a `Blob` URL) versus importing a module from a URL
  via a real dynamic `import()` (**not** sandboxed — full page privileges,
  same trust level as adding any other `<script>`).
- **Seven bundled reference examples** cover all supported types: Ring
  Modulator effect, Glass Bell instrument, Sunset theme, Octave Transpose
  MIDI processor, Peak/RMS analysis, Peak Normalize utility, and Plugin
  Library Inspector UI extension. They are working examples, not stubs.
- **Developer and diagnostics guide:** see
  `docs/plugins/THIRD_PARTY_PLUGIN_WORKFLOW.md`,
  `docs/plugins/examples/README.md`, and the compatibility/performance
  helpers in `src/plugins/diagnostics.js`.

---

## 2. Project structure

```
/Reeltape
├── index.html
├── package.json
├── vite.config.js
├── public/
│   ├── manifest.json
│   ├── service-worker.js
│   └── icons/
├── src/
│   ├── app.js                 # wires every module to the DOM
│   ├── css/                   # variables / layout / components / responsive
│   ├── audio/                 # AudioContext engine + live-input FX chain + pitch
│   ├── recording/             # take recorder, metronome/count-in, punch
│   ├── mixer/                 # Track/Bus models, Mixer routing+automation+metering
│   ├── effects/                # Phase 3 studio effects (EQ/dynamics/colour/
│   │                           #   modulation/spatial) + AudioWorklet DSP
│   ├── lyrics/                # lyrics doc, line+word tagging, auto-scroll,
│   │                           #   chord transpose, inline chord editor,
│   │                           #   .lrc import/export, singer mode
│   ├── export/                # WAV encoder + format-aware export manager
│   ├── storage/                # IndexedDB project store + autosave
│   ├── mobile/                 # Phase 9: pinch-zoom/swipe gestures,
│   │                           #   floating Mixer/Piano panels, orientation
│   ├── workers/                # Phase 10: waveform Web Worker + OffscreenCanvas,
│   │                           #   cached peak computation
│   ├── plugins/                # Phase 11: effect/instrument/theme plugin
│   │                           #   registry, AudioWorklet + Worker sandboxes,
│   │                           #   bundled example plugins
│   ├── ui/                    # waveform, VU meter, timeline, shortcuts, theme, undo
│   │                           #   (+ ui/pluginPanel.js: Plugin Manager tab)
│   └── utils/                 # ids, time formatting, shared DSP helpers
├── data/
│   └── app-info.json
└── README.md
```

Each module has one responsibility and no file tries to do everything —
`app.js` is the only place that imports across domains to wire the UI.

---

## 3. Installation & development

Requires [Node.js](https://nodejs.org) 18+.

```bash
cd Reeltape
npm install
npm run dev
```

This starts Vite's dev server (default `http://localhost:5173`) with hot
reload. Open it in Chrome, Edge, or Firefox. The microphone is only
requested when you start recording (Record, Punch Record, or Monitor) —
opening projects, playback, the mixer and the MIDI Studio work without it,
and if microphone access is denied the app says so and keeps everything else
usable.

### Home (Project Hub)

The app opens on **Home**: continue your most recent project, start from a template
(Blank, Songwriting, Beat, Keys & Melody — each only sets real state: BPM, landing
tab, MIDI instrument), search/sort/favourite projects, import a `.rtzip`, and use
the ⋯ menu on any project to open, rename, duplicate, export, view version
history or delete it. Listing reads small derived summaries (IndexedDB store
`projectMeta`, DB v3), never the audio. See `REELTAPE_PROJECT_HUB_AUDIT.md`.

### Design system

All UI colour, type, spacing, radius, elevation and motion values come from
design tokens (`src/css/variables.css` + `tokens.css`). See
`REELTAPE_DESIGN_SYSTEM.md`. Run `npm run dev` and open
`/design-system.html` for a live gallery of every primitive in both themes.

### Tests

```bash
npm test          # Node's built-in test runner — no extra dependencies
```

Requires Node.js 22+ (uses `node --test` with a glob). The suite in `tests/`
covers audio-engine/microphone initialisation, MIDI/drum/sampler and
generated-audio project persistence (including legacy projects and `.rtzip`
round trips), HTML escaping, and design-system guardrails (WCAG contrast of
every token pair in both themes, no raw colours/undefined variables in CSS,
focus/reduced-motion foundations). `tests/helpers/` holds Web Audio fakes and a test-only loader hook
for Vite's `?url` imports. Lint (ESLint) and browser smoke tests (Playwright)
are configured but need their dev dependencies installed first — see
`REELTAPE_PREMIUM_AUDIT.md` (Phase 0.5) for the exact commands.

> ES modules need to be served over HTTP — opening `index.html` directly
> via `file://` will not work (browsers block module imports from
> `file://`). Always use `npm run dev` or `npm run preview`, or any static
> file server.

## 4. Build for production

```bash
npm run build      # outputs to /dist
npm run preview    # serves /dist locally to sanity-check the build
```

`public/manifest.json`, `public/service-worker.js`, and `public/icons/`
are copied into `dist/` unchanged, alongside the bundled `index.html` and
hashed JS/CSS from `src/`.

To deploy, upload the contents of `dist/` to any static host (Netlify,
Vercel, GitHub Pages, S3, your own server). It must be served over HTTPS
(or `localhost`) — service workers and `getUserMedia` both require a
secure context.

## 5. Installing as an app / offline mode

Once served over HTTPS:

1. Open Reeltape in Chrome, Edge, or another PWA-capable browser.
2. You'll see an **⬇ Install** button in the header (or use the browser's
   own "Install app" / "Add to Home Screen" option).
3. After installing once while online, the service worker
   (`public/service-worker.js`) caches the app shell. Subsequent launches
   work fully offline — recording, mixing, effects, lyrics, and WAV/OGG
   export all run locally and need no network.
4. `CACHE_VERSION` at the top of `service-worker.js` controls cache
   invalidation — bump it on every release so returning users pick up the
   new build instead of a stale cached one.


### Phase 9 Prompt 01 — Professional Audio Export

The mixdown export panel supports real WAV PCM (16/24/32-bit), MP3 via the vendored LAME-derived `lamejs` encoder, and browser-native OGG/Opus, WEBM/Opus and AAC only when `MediaRecorder.isTypeSupported()` confirms the codec. WAV/MP3 support explicit sample-rate conversion and mono/stereo conversion. MP3 bitrate choices are 128–320 kbps. FLAC remains disabled because no verified FLAC encoder is bundled; it is never emitted by renaming another codec.

Optional loudness processing is deliberately labelled **average RMS dBFS**, not LUFS: it applies a whole-file RMS gain target (-14/-16/-18/-20 dBFS). The optional peak ceiling is a hard clip ceiling, not a look-ahead limiter. These controls are not a broadcast EBU R128/ITU-R BS.1770 loudness meter or true-peak limiter. Browser-native MediaRecorder codecs may control their own encoded sample-rate details.

Codec notes: `lamejs` is LGPL-licensed; retain its vendored license/notices when distributing. Native AAC/OGG availability depends on the browser's MediaRecorder implementation. No external or paid codec service is required.

## 6. Adding FLAC export (optional)

MP3 is already wired in for real (`src/export/mp3.js`, using the vendored
`src/vendor/lamejs.js`) and native AAC is feature-detected where the
browser supports it — see the Phase 7 section above for how both work.

FLAC is the one that's still not implemented. To add it for real:

1. Get a FLAC encoder as a JS/WASM file — there's no small pure-JS option
   comparable to `lamejs`; something like a WASM build of `libFLAC`, or
   `@ffmpeg/ffmpeg` (a WASM ffmpeg build, at the cost of a multi-MB
   download), would work.
2. Vendor it the same way `lamejs.js` was vendored: drop the file into
   `src/vendor/`, add a small `flac.js` alongside `mp3.js` that feeds the
   rendered `AudioBuffer`'s PCM samples through it, then wire an `flac`
   branch into `exportMixdown()` in `exportManager.js` and flip
   `EXPORT_FORMATS`'s `flac.available` to `true`.
3. Before shipping it, verify the same way MP3 was verified here: encode
   a short test tone and check the output with `ffprobe`/`ffmpeg` (or any
   real decoder) rather than trusting "no errors thrown."

## 7. Browser compatibility

| Feature | Chrome/Edge | Firefox | Safari |
|---|---|---|---|
| Recording (`getUserMedia`) | ✅ | ✅ | ✅ (iOS 14.3+) |
| MediaRecorder | ✅ | ✅ | ✅ (16.4+) |
| Web Audio effects chain | ✅ | ✅ | ✅ |
| OGG/Opus export | ✅ | ✅ | ❌ (falls back to WEBM/WAV) |
| PWA install prompt | ✅ | ⚠️ manual "Add to Home Screen" | ⚠️ manual "Add to Home Screen" |
| Offline via service worker | ✅ | ✅ | ✅ |

WAV export works everywhere, since it's hand-encoded and doesn't depend on
browser codec support.

## 8. Keyboard shortcuts

| Key | Action |
|---|---|
| `Space` | Play / Pause |
| `R` | Record / Stop |
| `M` | Mute selected track |
| `S` | Solo selected track |
| `Ctrl/Cmd+Z` | Undo |
| `Ctrl/Cmd+Shift+Z` | Redo |
| `Ctrl/Cmd+S` | Save project |

---

Built as a rebuild of the original single-file Reeltape prototype, kept
feature-for-feature and extended with a proper multi-track mixer, timeline,
project persistence, and PWA offline support.

## Audio storage architecture (Phase 3, Prompt 03)
Project records no longer contain audio bytes. Audio is stored as immutable, checksummed, chunked **assets**
(`audioAssets` + `audioChunks` stores, <= 8 MiB per chunk) and referenced by projects and version snapshots.
Saves stage and verify assets first and then commit the project record in one small transaction, so a crash
or quota error can never damage the last saved project. Unchanged audio is never rewritten, versions and
duplicates share assets, and older projects (inline audio) keep opening and are upgraded lazily in the
background. The `.rtzip` format is unchanged and independent of the internal layout. Details, the exact
commit protocol, measured limits and known limitations: `docs/PHASE_3_PROMPT_03_REPORT.md`.

## MIDI Phase 4 Prompt 01 additions

The MIDI Studio now includes Standard MIDI File Type 0/1 import and export (`src/midi/standardMidiFile.js`), channel-aware note metadata, pitch-bend/CC event preservation for supported events, MIDI clip quantize/humanize/transpose/split/duplicate helpers, per-step drum velocity, and persisted sampler-region and synth-envelope settings. Existing `.rtzip` project persistence continues to carry the optional `project.midi` payload; no audio chunk-store schema change is required.

MIDI import reports unsupported SysEx/meta events rather than claiming they were preserved. SMPTE-division MIDI files and some advanced SMF event classes remain unsupported; see `docs/PHASE_4_PROMPT_01_REPORT.md`.

### Accounts and workspaces (optional foundation)

ReelTape remains local-first: creating, saving, importing and exporting local projects does not require an account or subscription. Phase 8 Prompt 03 adds a provider-neutral authentication contract and local workspace/project-library metadata. No authentication provider, remote workspace backend, cloud quota service or remote device-session service is configured by default. Browser storage quota values are estimates, not a cloud plan limit. Local role metadata is not a substitute for server-side authorization.


## Phase 8 Prompt 05 — Collaboration Security & Reliability

Added `server/collaborationAuthority.js`, a provider-neutral server-side authority module. The host must supply real token verification and trusted workspace/project membership lookup. The module enforces origin allowlists (when configured), authenticated identity, server-derived roles, project scope, write permissions, bounded frames, rate limits, operation authorization, authoritative sequence numbers, idempotency, bounded replay history, snapshot-required recovery, and client revocation. This is a server integration foundation, not a deployed WebSocket service: no token provider, database membership adapter, or live collaboration backend is configured by default. Local DAW workflows remain independent.
