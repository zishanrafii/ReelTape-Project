# ReelTape Phase 5 — Prompt 01: AI Music Intelligence Foundation

## Scope delivered

This increment establishes a real, local-first AI Music Intelligence foundation. It does not claim that the browser contains neural models. DSP and theory-based algorithms are labeled as algorithmic/local processing; model-dependent tools remain unavailable until a real model/provider is configured.

### Implemented

- **Composition Lab:** deterministic, seeded diatonic MIDI composition for major/minor/Dorian/pentatonic scales and pop/romantic/rock/cinematic/ambient/jazz styles. Generates chord voicings, bass notes and melody notes as a native `MidiClip`.
- **Piano Roll integration:** generated compositions can be applied as a new MIDI clip. The apply action exposes an immediate undo control that removes the generated clip and restores the previously selected clip.
- **Natural-language proposal parser:** extracts a supported key, scale, genre, bar count and BPM from simple music-production commands. It prepares a proposal and requires a separate preview/apply action; it never edits a project directly.
- **Silence Detection:** frame-RMS analysis with configurable threshold and minimum duration, returning exact time regions.
- **Adaptive Noise Gate:** local RMS downward expander with attack/release smoothing. It is explicitly not represented as neural noise removal.
- **Click Repair:** conservative isolated impulse detection and neighbor interpolation, returning a new buffer and repair count.
- **Mix Assistant:** measures peak, RMS, clipped samples, DC offset and channel peaks; produces rule-based suggestions without silently changing the audio.
- **Audio processing workflow:** processed audio is added as a new track, preserving the original track; existing app snapshot undo is retained for audio-track insertion.
- **Honest model status:** stem separation, vocal isolation, vocal cleaning, learned denoising/dereverb, and learned harmony generation remain unavailable until a real trained model or cloud service is configured.

## Architecture / safety

- New local services: `src/ai/audioTools.js`, `src/ai/composition.js`.
- Existing AI registry remains the single dispatch point; new tools are registered there.
- Generated MIDI uses the existing `MidiClip` model and is compatible with the current MIDI project serialization.
- Source audio is never modified in-place by the new audio tools.
- User approval is required before generated MIDI is inserted; mix suggestions do not auto-apply.
- No API keys, remote calls, external model weights, or new dependencies were added.
- Existing visual design tokens and layout are reused; no global redesign or unrelated CSS files were changed.

## Explicitly not delivered in this increment

- Neural stem separation / vocal isolation.
- Neural noise removal, de-reverb, vocal enhancement, pitch correction or voice conversion.
- Audio-to-MIDI transcription and polyphonic pitch tracking.
- Cloud AI provider integration, account/key management, billing controls or GPU job orchestration.
- Full project-wide natural-language automation, automatic track organization, genre recognition or section segmentation.

These require model/provider decisions and dedicated verification; the app must not display fabricated model outputs.

See `PHASE_5_PROMPT_01_FILE_INVENTORY.md` for the exact added/modified/deleted file list.

## Validation

- Automated tests: **283/283 passed** after this increment.
- New Phase 5 tests cover silence timing, non-destructive noise gating, impulse repair, measured mix suggestions, deterministic MIDI composition, command proposal parsing and honest model-unavailable behavior.
- Source syntax checks and archive integrity are recorded in the release audit.
- Production build and real-browser/device/audio-hardware validation remain unverified because Vite/Playwright/browser tooling is not installed in this offline environment.
