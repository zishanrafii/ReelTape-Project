# Development Backlog (cumulative). Historical phase items are retained. Complexity: S <0.5d, M 1-2d, L 3-5d, XL >1wk. V = verified in browser, S = static review.

## P0 Critical (data loss / core function broken)
| ID | Task | Files | Reason | Deps | Acceptance | Cx |
|---|---|---|---|---|---|---|
| P0-01 V **DONE (Prompt 03; premise corrected, see report section 0)** | Store audio outside the project record (per-asset store or Blobs); migrate DB v3->v4 non-destructively, keep reading legacy records | storage/projectStore.js, audioAssets.js, app.js | U5: 128 MB fails | P0-02 | 500 MB project saves/loads; legacy v3 project opens; migration test | L |
| P0-02 V **DONE (P02)** | Save/autosave error handling: catch, toast + status, retry, quota detection, `navigator.storage.persist()`, readable errors | autosave.js, app.js, projectStore.js | silent loss; U5 | none | forced failure is never silent; persist requested | M |
| P0-03 V **DONE (P02)** | Persist `lineChords` (serialize, signature, zip, openProject, reset, versions), additive/back-compat | app.js, projectZip.js, lyrics.js | U1b | none | chords survive save/reload/export/import/restore; old projects load | S |
| P0-04 V **DONE (P02)** | Fix first-chord placement (`data-line-idx` on chordless lines) | lyrics/chordEditor.js | U1a | none | click on empty line places chord; test | S |
| P0-05 V **DONE (P02)** | Reading mode must not wipe timing/chords when text unchanged; remap on edit | app.js, lyrics.js | U2 | P0-03 | Edit->Reading same text keeps tags | M |
| P0-06 V **DONE (P02)** | Unknown/disabled effect type must not break play/export: skip + warn, own-property registry lookup | effects/index.js, plugin adapters | E5, U3 | none | project with missing plugin plays and exports with toast | S |
| P0-07 S **DONE (P02)** | Version restore: snapshot current state first, add catch, keep `loading` until success | app.js | half-loaded autosave overwrite risk | none | failed restore leaves project intact | S |

## P1 High
| ID | Task | Files | Reason | Cx |
|---|---|---|---|---|
| P1-01 V | `playFrom` generation token; start all tracks from one captured time after graph build | mixer/mixer.js | E3 + start skew *(S)* | M |
| P1-02 V | Dispose effect graphs on stop (stop LFOs, disconnect); `dispose()` in shell | mixer.js, effects/*.js | E4 | M |
| P1-03 V | Noise gate: per-channel envelope/gain state | effects/dsp-processor.js | E1 | S |
| P1-04 V | Live fades in playFrom + fade UI; fix README claim | mixer.js, ui/timeline.js | E2 | M |
| P1-05 V | Implement pitch (detune/playbackRate) or remove control | app.js, mixer.js | dead slider | M |
| P1-06 V | Sanitize imported track meta (whitelist keys, finite numbers, clamp gain, ignore `__proto__`/`toJSON`) | app.js openProject, track.js, projectSummary.js | E8 hearing safety | M |
| P1-07 V | Plugin security: relabel Worker tier; restrict worker capabilities (CSP/iframe sandbox); confirm dialog for module plugins; add CSP | workerSandbox.js, pluginPanel.js, index.html | E6 | L |
| P1-08 S | Backup restore: validate records, collisions as copies, per-project try/catch, stream | storage/backup.js | silent overwrite | M |
| P1-09 V | ZIP reader: check method, CRC, bounds; friendly errors; optional DecompressionStream inflate | projectZip.js, backup.js | U4 | M |
| P1-10 S/RD | AudioContext `statechange` recovery; stop/warn recording on interruption; resume on visibility | engine.js, app.js | mobile | M |
| P1-11 V/RD | Recorder: `timeslice`, incremental persistence, `onerror`, fix `durationHint`, optional dry record + latency compensation | recorder.js, engine.js | E11 | L |
| P1-12 | Restore test pipeline: eslint + @playwright/test in devDeps, fix stale e2e selectors, CI runs tests | package.json, e2e, deploy.yml | blocked here | M |
| P1-13 | With network: `npm ci`, `vite build`, e2e; record in TEST_RESULTS | n/a | blocked here | S |

## P2 Medium
P2-01 Break up `app.js` behind characterization tests (XL). P2-02 **DONE (Phase 6 Prompt 02)** Reverb/delay insert effects added; shared aux sends remain supported. P2-03 SW: no index.html fallback for non-navigation, precache lazy chunks, build-derived version, self-host fonts (M). P2-04 PNG icons incl. apple-touch (S). P2-05 MP3 in Worker with progress; 24-bit/float WAV + dither; clip warning (M). P2-06 Version history as deltas/shared assets (L). P2-07 Undo for clips/lyrics/MIDI/buses (L). P2-08 LICENSE + lamejs LGPL notice; confirm lazy load in build; disable public sourcemaps (S). P2-09 Firefox/Safari/iOS/Android real-device pass; correct README table (L). P2-10 Tests: noise gate, mixer race, schema round trip, ZIP, plugin disable, LRC, ripple/quantize (L).

## P3 Low
Tab bar clipping at 1440 px; remove dead modules / `onResetClip`; punch crossfade; `getLivePeak` per-frame allocation; MIDI loop drift; replace native `prompt()`; renderMixdown tail padding; `Object.hasOwn` for plugin-state keys; theme-plugin CSS value sanitization; unify version strings.

## Added by Phase 3 Prompt 02 (found while fixing)
| ID | Task | Cx |
|---|---|---|
| P1-14 | `openDb()` opens a new IndexedDB connection per call and never closes it; use one shared connection | S |
| P1-15 | Browser-test version restore while a *different* project is open (flush path is implemented but untested) | S |
| P2-11 | Include the lyrics editor text in the change signature (typed-but-not-"Reading" text is lost on reload) | S |
| P2-12 | Version pruning should never drop the version currently being restored; consider exempting pre-restore snapshots from the 20 cap | S |
| P2-13 | Lyrics UI view mode (Edit/Reading) persists across project switches; reset it on open | S |
| P2-14 **DONE** | P0-01 follow-up: the 'too large' message was softened; the 128 MB limit only exists in private profiles (see Prompt 03 report) | S |
Note: P0-01 is resolved by Prompt 03. P1-14 (openDb connection leak) is also fixed (one shared connection).

## Added by Phase 3 Prompt 03
| ID | Task | Cx |
|---|---|---|
| P1-16 | Test Firefox and Safari/iOS: real record/quota limits, Blob/ArrayBuffer behaviour, `strict` durability, Web Locks availability; tune chunk size if needed | M |
| P1-17 | Real Android device pass: save/migrate/export/import a 100+ MB project; measure decode memory and recording-time migration pause | M |
| P1-18 | Two-tab test: concurrent save, migration and GC across tabs | M |
| P2-15 | Progress UI for large first saves/imports (the store already emits `onProgress`) | S |
| P2-16 | UI to delete a single version (`deleteVersion` exists) and per-project storage size in the Hub | S |
| P2-17 | Optional ZIP64 support to lift the 4 GB `.rtzip` cap | M |
| P2-18 | Consider SHA-256 (where `crypto.subtle` exists) in addition to CRC-32 for assets | S |
| P2-19 | Add version history to full backups (opt-in) and a collision policy for full restore (copy vs overwrite) | M |
| P2-20 | Run the browser verification scripts in CI (needs @playwright/test + browsers) | M |

## Added by Phase 3 Prompt 03.1
| ID | Task | Cx |
|---|---|---|
| P2-21 | Conflict repair UI: when an in-app save is rejected with a content/size conflict, offer "export backup" and "store under a new id" instead of a message only | S |
| P2-22 | Use `crypto.subtle` SHA-256 (where available) as the asset fingerprint alongside CRC-32 (extends P2-18) | S |
| P2-23 | Make the app's registry produce `Blob`s only (retire the `ArrayBuffer` path) so no source is ever re-hashed | S |

## Phase 4 Prompt 01 follow-up backlog
| Priority | Task | Notes |
|---|---|---|
| P1 | Full MIDI expression automation lane | Editable CC, pitch bend, channel pressure and poly-aftertouch automation with real playback mapping |
| P1 | Tempo-map SMF support | Preserve multiple tempo changes across tracks instead of one project tempo |
| P1 | Real-browser audio/MIDI QA | Chromium audio output, hardware MIDI, stop/cleanup, suspended AudioContext and mobile touch tests |
| P2 | Multi-sample zones | Velocity/key-zone mapping and sample start/end loop points |
| P2 | Type 0 program conflict reporting | Warn when multiple same-channel clips request different programs in one Type 0 export |


## Phase 6 Prompt 01 verification follow-up
| Priority | Task | Notes |
|---|---|---|
| P1 | Run real-browser mixer signal-flow QA | Verify pre/post send audio, bus volume automation playback and offline export parity in Chromium with installed browser tooling. |
| P1 | Production build and device QA | Install project dependencies in a network-enabled build environment; validate production build and Android/desktop audio behavior. |

## Phase 6 Prompt 02 follow-up QA
| Priority | Task | Notes |
|---|---|---|
| P1 | Real-browser AudioWorklet QA | Verify expander and external sidechain compressor on Chromium/Firefox/Safari where AudioWorklet is available; test connected-but-silent key input and track removal |
| P1 | Audible FX quality and offline parity | Listen/measure reverb decay, delay feedback stability, sidechain ducking and offline mixdown parity at multiple sample rates |
| P1 | Mobile/desktop device pass | Confirm FX Rack source selector touch usability, CPU load and playback stability on actual devices |


## Phase 6 Prompt 03 follow-up QA
| Priority | Task | Notes |
|---|---|---|
| P1 | Real-browser automation recording QA | Verify Write/Touch/Latch gestures, pointer capture and long sessions in Chromium/Firefox/Safari. |
| P1 | Effect automation export parity | Effect parameter automation currently updates live effect instances on the UI frame loop; add render-time parameter scheduling/automation for offline mixdown. |
| P1 | Automation editor interaction QA | Test canvas point editing with touch, mouse, keyboard accessibility and dense automation curves on narrow screens. |
| P1 | Build and device validation | Run production build and real Android/desktop audio playback once dependencies and test devices are available. |

## Phase 6 Prompt 04 follow-up QA
| Priority | Task | Notes |
|---|---|---|
| P1 | Standards conformance review | Validate K-weighting coefficients, channel weighting, gating and true-peak oversampling against trusted BS.1770/EBU test vectors before claiming compliance. |
| P1 | Mastering chain listening and meter QA | Verify crossover summing, mono/stereo input, limiter ceiling, LUFS/true-peak values and reference comparisons in real browsers. |
| P1 | Reference alignment and loudness matching | Add optional time alignment, audition switching and non-destructive gain matching after the basic reference comparison is validated. |
| P1 | Production build/device validation | Build with installed Vite and test offline rendering, memory use and touch workflow on Android/desktop. |

## Phase 6 Prompt 05 — Mixing Reliability & Quality

Implemented diagnostics and reliability coverage: routing topology regression tests, bypassed-insert graph omission, sample/frame clipping analysis, AudioContext latency reporting, session-load estimation, and deterministic AudioBuffer comparison for export consistency checks. See `PHASE_6_PROMPT_05_REPORT.md` and `PHASE_6_PROMPT_05_AUDIT.md`.

Remaining release QA: browser/device audio routing and latency measurements, audible bypass switching while playback is active, real large-session performance profiling, and production build (requires installing Vite dependencies). The browser exposes latency values for observation; this implementation does not pretend it can force hardware buffer size or guarantee a lower device latency.


## Phase 7 Prompt 01 — Plugin Architecture & SDK

Implemented: versioned Plugin API/manifest contract, backward-compatible normalization, semantic-version validation, exact implementation-path checks, effect parameter schema validation, theme variable guardrails, public SDK helpers, and API/runtime metadata in the Plugin Manager. See `PHASE_7_PROMPT_01_REPORT.md`.

Phase 7 Prompt 01 through 05 are implemented. Browser plugin hosting is not native VST/AU hosting; a future Desktop Bridge remains separate work.

## Phase 7 Prompt 02 follow-up QA
| Priority | Task | Notes |
|---|---|---|
| P1 | Persistent local plugin package storage | Current local JS/MJS file installs are session-only; design an explicit package store/import restore flow with quota and integrity handling before claiming durable installation |
| P1 | Browser/CSP install validation | Verify Blob module import, HTTPS module CORS, explicit trust confirmation, duplicate IDs and failure recovery in supported browsers |
| P1 | Plugin lifecycle browser QA | Exercise enable/disable/remove while plugins are referenced by tracks, instruments, themes and open sessions |
| P2 | Plugin update workflow | Add signed/verified update metadata and safe version replacement; do not auto-update executable code |

## Phase 7 Prompt 03 follow-up QA
| Priority | Task | Notes |
|---|---|---|
| P1 | Browser security validation | Verify Worker API guards, permission behavior, Blob worker CSP, and module loading in Chromium/Firefox/Safari; treat guards as defense-in-depth, not a hardened sandbox. |
| P1 | AudioWorklet crash recovery | Trigger processorerror in a real browser and verify dry-path fallback, plugin error state, track continuity, and safe reactivation. |
| P1 | Permission persistence and revocation | Verify grant/revoke behavior across reloads, corrupt localStorage state, and plugin reactivation. |
| P1 | Runtime stress testing | Test Worker timeout, max pending tasks, large payload rejection, and CPU-heavy AudioWorklet behavior on real devices. |


## Phase 7 Prompt 04 follow-up QA
| Priority | Task | Notes |
|---|---|---|
| P1 | MIDI processor browser integration QA | Verify processor ordering, playback and offline bounce parity with multiple clips and MIDI instruments; validate disabled-by-default behavior. |
| P1 | Analysis/utility plugin UX | Validate plugin analysis entries in AI Studio and add purpose-built host workflows for utility actions where needed. |
| P1 | UI extension lifecycle QA | Verify mount/unmount cleanup across panel rerenders, mobile layouts and plugin disable/remove. |
| P1 | Plugin type security review | Main-thread MIDI, analysis, utility and UI extension callbacks remain trusted code; review API surface and extension DOM access. |


## Phase 7 Prompt 05 — Plugin Ecosystem & Testing

Implemented a public third-party developer workflow, seven working reference-plugin examples (Effect, Instrument, Theme, MIDI Processor, Analysis, Utility, UI Extension), non-activating host compatibility diagnostics, and a bounded async/sync workload benchmark helper reporting average/median/p95/max duration and throughput. Added compatibility/performance-focused tests and developer docs. See `plugins/THIRD_PARTY_PLUGIN_WORKFLOW.md`, `plugins/examples/README.md`, and the Prompt 05 audit/report/inventory.

Remaining release QA: real-browser plugin activation/deactivation across all seven types; AudioWorklet/Worker browser compatibility and CSP; audio live/offline parity; CPU/memory/audio-glitch profiling on target devices; third-party package install/update and provenance/signature workflow. Benchmark results are elapsed time for the supplied task only, not a full browser CPU or real-time audio certification. Native VST/AU remains unsupported by this browser plugin API.


## Phase 8 Prompt 01 — Project Portability
| Priority | Task | Notes |
|---|---|---|
| P1 | Add ZIP64 support | Current STORE writer/reader deliberately rejects ZIP64; archives remain capped below 4 GB. |
| P1 | Add opt-in version-history export to full backups | Current backup preserves projects and favorites, not the per-project version timeline. |
| P1 | Real-device portability QA | Validate 100+ MB `.rtzip` export/import and memory pressure on Android, iOS/Safari and Firefox. |
| P2 | Add backup restore collision choices | Current restore overwrites a project with the same project id; offer copy/overwrite choice in a future UX pass. |
| P2 | Consider cryptographic archive signatures | CRC-32 detects accidental corruption, not malicious tampering or authenticity. |


## Phase 8 Prompt 02 — Cloud Sync Architecture
| Priority | Task | Notes |
|---|---|---|
| P1 | Select/provision an optional cloud provider and implement its server contract | Prompt 02 ships a provider-neutral HTTPS adapter and CAS revision protocol only; no vendor account, credentials or backend is provisioned. |
| P1 | Account/workspace authorization | Implement in Phase 8 Prompt 03; ensure project ownership checks and token refresh before enabling live sync. |
| P1 | Asset-level incremental transfer | Current optimization skips unchanged project snapshots; add content-addressed asset manifests/chunk transfer and resumable large uploads before claiming binary delta sync. |
| P1 | Conflict resolution UX | Engine safely detects conflicts and refuses overwrite; provide explicit keep-local/keep-cloud/duplicate/merge choices in the project UI. |
| P1 | Real network/offline QA | Validate interrupted uploads, retry/backoff, server CAS races, large files, quotas and browser online/offline transitions against a real provider. |
| P2 | Encryption at rest / key strategy | Define provider-side encryption and optional client-side encryption/key recovery before storing private project content remotely. |

## Phase 8 Prompt 03 — Account & Workspace

| Status | Item | Notes |
|---|---|---|
| DONE (local architecture) | Provider-neutral authentication contract | `AccountService` validates provider sessions and supports sign-in/session refresh/sign-out when a provider is injected. No provider or credentials are configured by default. |
| DONE (local architecture) | Workspace metadata and active workspace | Personal/team workspace records persist locally; local projects remain independent of account state. |
| DONE (local architecture) | Project library links and role checks | Workspace project links support owner/editor/viewer metadata and local permission checks. This is not server authorization. |
| DONE (estimates only) | Storage quota reporting | Browser storage usage/quota is reported as an estimate; provider quota is shown only when explicitly supplied by a configured provider. |
| DONE (local registry) | Device registry | Local device metadata can be listed and marked revoked. Remote device logout/revocation requires a real auth backend. |
| P1 | Configure a real authentication provider and server-side authorization | Required before multi-device account features, remote workspace membership, or enforceable permissions can be enabled. |
| P1 | Cloud quota enforcement and project-library API | Requires a selected provider/backend and server-side quota accounting. |
| P1 | Real device-session management | Requires provider-issued device/session identifiers and server-side revocation. |


## Phase 8 Prompt 04 — Real-time Collaboration
| Priority | Task | Notes |
|---|---|---|
| P1 | Provision a secure collaboration backend | Required for authenticated rooms, server-authoritative sequence numbers, durable operation deduplication, membership and role enforcement. No backend is configured. |
| P1 | Connect account/workspace authorization | Prompt 03 is local metadata only; bind real provider sessions and server-side workspace membership before enabling live collaboration. |
| P1 | Wire collaboration events to DAW editing commands | Coordinator exposes an operation callback but does not yet map timeline, mixer, MIDI or automation changes to a stable operation schema. |
| P1 | Conflict/recovery protocol | Add snapshot checkpoints, replay/resync after reconnect, gap detection, compaction and explicit conflict handling. |
| P1 | Real-time QA | Test two or more authenticated browsers, latency, reconnect, packet loss, offline transitions, mobile backgrounding and concurrent edits. |
| P2 | Presence UI | Add participant list, cursor/selection indicators and editing locks/soft-lock policy without changing the approved visual system. |


## Phase 8 Prompt 05 — Collaboration Security & Reliability

- [ ] Connect collaboration authority to a production token verifier, persistent membership store, WebSocket gateway, and durable operation log; add deployment-level abuse/load and multi-device recovery tests.

## Phase 9 Prompt 01 — Professional Audio Export

- [ ] Bundle and license-audit a verified FLAC encoder before enabling FLAC.
- [ ] Add standards-compliant EBU R128 / ITU-R BS.1770 integrated LUFS measurement, true-peak measurement and look-ahead limiting; current RMS dBFS target and hard ceiling are explicitly not substitutes.
- [ ] Browser/device matrix for MediaRecorder AAC and OGG/Opus codec availability, output sample-rate metadata and playback compatibility.
- [ ] Validate long-form/high-sample-rate 24-bit exports for memory pressure on Android, iOS/Safari and desktop browsers.

## Phase 9 Prompt 02 — Advanced Stem Export

- [ ] Add optional bus/send/sidechain-aware per-track stem modes, with explicit definitions for pre/post-fader and FX return inclusion.
- [ ] Add real-browser audition/loopback comparison for track and group stems against mixer solo renders, including automation and effect tails.
- [ ] Add a memory/long-session stress matrix for large batches and large timeline regions on Android, iOS/Safari and desktop browsers.
- [ ] Add a dedicated stem export preset library after user testing establishes useful default naming and grouping workflows.

## Phase 9 Prompt 03 — MIDI & Video Export

- [ ] Run real-browser MediaRecorder verification across Chromium, Firefox and Safari/WebKit; verify WebM audio/video playback, synchronization, duration, frame rate and output dimensions.
- [ ] Stress-test long sessions at 1080p/60 FPS on Android, iOS and desktop for memory pressure, encoder errors and background-tab throttling.
- [ ] Evaluate MP4/H.264 only after a compatible encoder is verified for target browsers and all third-party codec/library licensing obligations are documented; do not relabel WebM as MP4.
- [ ] Consider word-level karaoke lyric animation as a separately scoped enhancement; current lyrics video is line-timestamp based.


## Phase 9 Prompt 04 — Metadata & Artwork

- [ ] Verify ID3v2.3 tags and APIC artwork in independent desktop/mobile media players and validate artwork display/encoding edge cases.
- [ ] Verify RIFF LIST/INFO tags with independent WAV metadata readers and test WAVs containing pre-existing trailing chunks.
- [ ] Evaluate metadata support for OGG/Opus, WebM/Opus and AAC only after browser/container compatibility is verified; never claim tags that are not written.
- [ ] Consider optional image downscaling/transcoding after testing memory usage and artwork quality on mobile devices.

## Phase 9 Prompt 05 — Publishing Studio

- [ ] Add standards-based integrated LUFS, loudness range and oversampled true-peak analysis/limiting only after a verified implementation and licensing/compatibility review; current RMS and sample-peak checks are explicitly advisory.
- [ ] Consider persistent crash-resumable render jobs only if the browser can safely preserve project/audio references and resource constraints; current pending queue is intentionally page-session-only.
- [ ] Run preset and export-queue QA on Chromium, Firefox, Safari/WebKit and Android/iOS devices, including browser encoder availability and large-project memory pressure.
- [ ] Validate platform-specific delivery presets against current official platform guidance before claiming compliance; current presets are starting points only.


## Phase 10 — QA, Optimization & Public Release

### Prompt sequence
1. Full System Audit — completed; see `PHASE_10_PROMPT_01_AUDIT.md`.
2. Cross-platform Compatibility.
3. Performance Optimization.
4. Reliability & Security Testing.
5. Automated Testing & CI/CD.
6. Final UI/UX Polish.
7. Release Preparation.

### Audit findings carried forward
| Priority | Task | Acceptance / notes |
|---|---|---|
| P1 | Production build and deployment validation | Run `npm ci`, `npm run build`, verify GitHub Pages base path, PWA assets and deployment workflow in CI. |
| P1 | Recording and interruption QA | Verify long recordings, permissions, AudioContext suspension, device changes, backgrounding, memory pressure and recovery on desktop/mobile browsers. |
| P1 | Resolve/retest live audio partials | Reproduce live fades, pitch control path, stereo noise gate, loop/punch recording and mixer routing lifecycle findings; add regression tests before changing behavior. |
| P1 | Cross-browser/device compatibility | Chromium, Firefox, Safari/WebKit, Android and iOS matrix for audio, storage, MIDI, codecs, touch and PWA. |
| P1 | Production cloud/collaboration boundary | Keep cloud sync/account/collaboration described as foundations until real provider, server authorization, durable collaboration backend and multi-client tests exist. |
| P1 | Plugin security and abuse testing | Exercise malicious manifests/URLs, untrusted plugin code, message validation, resource exhaustion and sandbox trust boundaries. |
| P2 | Browser E2E coverage | Expand maintained end-to-end coverage beyond the current historical scripts/spec; include record-save-reopen, mixer, MIDI, import/export and publishing flows. |
| P2 | App orchestration maintainability | Characterize behavior before extracting responsibilities from the ~3,215-line `src/app.js`; no broad refactor without tests. |
| P2 | Export interoperability and loudness | Independent media-player/codec QA; standards-based LUFS/true-peak only after validated implementation. |
| P2 | PWA offline completeness | Validate lazy-loaded chunks and fonts offline; define cache strategy and update behavior. |

Do not mark these items complete from static module presence alone. Keep local AI inference/model downloads deferred until the user has a computer.

### Phase 10 Prompt 02 — Cross-platform Compatibility

- [ ] Execute the device/browser matrix on real Chromium, Firefox and Safari/WebKit releases across Windows, macOS, Linux, Android and iOS/iPadOS; capture versioned results.
- [ ] Validate permission denial/recovery, microphone switching, AudioContext resume/suspend, backgrounding, long recording, storage quota pressure and actual codec encode/decode.
- [ ] Verify PWA installation/update/offline behavior on supported desktop and mobile browsers; API presence alone is not installability proof.
- [ ] Keep Web MIDI, wake lock and File System Access optional; preserve keyboard/on-screen MIDI and browser download fallbacks.

### Phase 10 Prompt 03 — Performance Optimization

- [x] Replace continuous idle meter/automation animation-frame wakeups with an adaptive shared cadence while preserving interactive playback automation and visible Mixer meters.
- [x] Add unit coverage for all cadence states, including hidden-page playback priority.
- [ ] Profile large projects and long sessions on real Android and desktop devices; record CPU, memory, and responsiveness baselines before claiming measured gains.
- [ ] Profile large audio waveform worker transfer costs and the no-Worker fallback on lower-memory devices.
- [ ] Measure export peak memory and main-thread blocking for long MP3/WAV and video renders; optimize only with regression coverage.
- Keep local neural AI inference/model downloads deferred until the user has a computer; no paid API is required for this phase.

### Phase 10 Prompt 04 — Reliability & Security Testing

- [x] Bound ZIP central-directory parsing (64 MiB), entry count (20,000), entry-name length (1,024 bytes), project manifest size (16 MiB), and imported track count (10,000).
- [x] Add regression tests for oversized central directories, oversized manifests and excessive track counts.
- [ ] Exercise browser crash/force-close during recording and save, IndexedDB quota exhaustion, interrupted migration, multi-tab contention and recovery on real browsers/devices.
- [ ] Run adversarial plugin tests against URL/manifest validation, Worker message handling, resource exhaustion and same-origin trust assumptions; do not call Worker/Worklet a hostile-code sandbox.
- [ ] Stress-test long recordings, large projects, repeated import/export, autosave and version restore while verifying byte-for-byte asset integrity.
- [ ] Verify backup restoration from a separately downloaded ZIP on a clean browser profile before release.

### Phase 10 Prompt 05 — Automated Testing & CI/CD

- [x] Add a repeatable `npm run check:syntax` command covering JavaScript/MJS/CJS under `src`, `server`, `tests` and `scripts`.
- [x] Gate pull requests to `main` on `npm ci`, the full automated test suite, syntax validation and a production build.
- [x] Gate GitHub Pages deployment on successful test and build jobs; prevent deployment from pull-request events.
- [ ] Confirm the workflow with an actual GitHub Actions run after the updated project is pushed to the connected repository.
- [ ] Add maintained Playwright browser projects and execute Chromium, Firefox and WebKit end-to-end flows in CI when browser dependencies and CI runtime are provisioned.
- [ ] Add workflow artifacts for browser traces/screenshots on failure and publish release artifacts only after release checks pass.

### Phase 10 Prompt 06 — Final UI/UX Polish

- [x] Add a final presentation-only CSS layer for narrow-screen tab scrolling, long-content wrapping, touch-control scroll margins and mobile dialog safe areas.
- [x] Add focused regression checks that verify stylesheet order and the intended responsive/accessibility CSS contracts.
- [x] Preserve the existing redesign, theme tokens, feature DOM hooks and application runtime behavior.
- [x] Verify full suite (468/468) and syntax check (214/214); local production build remains blocked by missing Vite dependency.
- [ ] Complete manual keyboard-only, screen-reader, 200% zoom, Windows forced-colors and real Android/iOS touch QA before public release.

## Phase 10 Release Gate — Prompt 07

Release candidate metadata is prepared as version 2.8.0. Before public production certification, complete `docs/RELEASE_CHECKLIST.md`, especially clean `npm ci` + production build, remote GitHub Actions deployment from the existing repository, cross-browser/device verification, audio recording/export QA, crash-recovery/security testing and accessibility review. Do not treat capability detection or unit tests as device certification.
