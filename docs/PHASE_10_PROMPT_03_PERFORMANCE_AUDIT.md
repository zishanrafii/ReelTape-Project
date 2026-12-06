# Phase 10 Prompt 03 — Performance Optimization Audit

## Scope

Optimize measurable recurring work without changing the approved visual design, audio signal graph, project data format, or feature behavior. Focus on idle CPU wakeups and keep playback automation responsive.

## Findings and changes

### P1 — Meter/automation loop woke the main thread continuously while idle

`src/app.js` ran the shared mixer meter/automation loop through `requestAnimationFrame` continuously, including when the Mixer view was not visible and playback was stopped. The loop's work is useful at interactive cadence during playback (automation parameter updates) and while the Mixer view is visible (meter rendering), but not at 60 frames per second on an idle non-Mixer view.

**Change:** added `src/utils/performance.js` with a small, pure cadence policy and switched the shared loop to an adaptive timer:

- 16 ms while playback is active, even if the Mixer tab is hidden, so automation remains responsive.
- 16 ms while the Mixer tab is visible, so live meters remain smooth.
- 250 ms on a visible page when idle outside the Mixer tab.
- 1000 ms on a hidden page when idle.

Tab selection and `visibilitychange` wake the loop so it can select the appropriate cadence. The timer remains a single shared loop; it does not create one timer per meter or track.

### Existing performance foundations retained

- Static timeline waveform peak computation is already cached per AudioBuffer/width and uses a Worker/OffscreenCanvas where available (`src/workers/waveformClient.js`).
- Project summaries use bounded coarse peak sampling and WeakMap caching (`src/storage/projectSummary.js`).
- The app defers storage maintenance until after initial paint and lazily initializes audio/microphone features.
- No broad `src/app.js` refactor was attempted; that remains gated on characterization coverage.

## Risk and limitations

- This is a scheduling optimization, not a benchmark claim. No CPU percentage or battery-life improvement is asserted without device profiling.
- Browser timer throttling still applies, especially in background tabs. The audio engine's own Web Audio scheduling remains responsible for sound timing; this loop updates UI and automation controls.
- Real-device profiling on Android and desktop browsers remains pending.
- Large-project render/export memory, long-session audio behavior, and worker fallback profiling remain future performance test targets.

## Verification

- Five focused tests cover active playback, visible Mixer, idle non-Mixer, hidden idle page, and playback priority while hidden.
- Full test suite: 462 passed, 0 failed, 0 skipped.
- JavaScript/MJS syntax: 212 files passed.
- Production build: attempted but blocked because `vite` is not installed in the offline environment (`vite: not found`, exit 127); no package download/install attempted.
- Browser/device performance profiling: not run.
