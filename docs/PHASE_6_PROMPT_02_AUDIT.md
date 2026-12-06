# Phase 6 Prompt 02 — Professional Audio Effects & Processing Audit

## Base and constraints
- Base: `ReelTape_Phase6_Prompt01_Advanced_Mixer_Complete.zip` (Phase 6 Prompt 01 complete archive).
- Preserve the existing visual redesign and current mixer/FX rack interaction model.
- No new repository, paid API requirement, local AI model runtime, or large model download.
- Keep project inserts as serializable descriptors; construct Web Audio nodes per playback/render pass.

## Existing capability confirmed
- Parametric/graphic EQ, compressor, multiband compressor, limiter, noise gate, de-esser, saturation/colour, chorus, flanger, phaser, vibrato, tremolo and stereo widener already existed.
- FX insert chains are used by both live playback and offline mixdown.
- Generic FX Rack controls are driven by `EFFECT_REGISTRY` and `paramSchema`.

## Gaps selected for this increment
- No dedicated insert reverb or delay in the FX registry.
- No dedicated downward expander.
- No external-key sidechain compressor or persistent source-track selection/routing.

## Implementation design
- Add deterministic generated convolution reverb and feedback delay as native Web Audio insert effects.
- Add AudioWorklet downward expander and external-sidechain compressor; no neural inference or external service.
- Store the sidechain source track ID as additive metadata on the insert descriptor.
- Connect selected source track's pre-insert input trim node to the compressor's second AudioWorklet input for both live playback and offline rendering.
- If no external source is selected/available, sidechain compressor uses its own main input as detector.
- Use the existing FX Rack and styling; no CSS redesign.

## Risks / verification boundaries
- AudioWorklet processing and signal sound quality still need real-browser audio QA.
- Production build depends on Vite being installed; prior environment lacked it.
- Hardware, Android and desktop DAW QA are not claimed by automated Node tests.
