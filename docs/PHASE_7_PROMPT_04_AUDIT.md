# Phase 7 Prompt 04 — Plugin Types Audit

## Base
- Source archive: `ReelTape_Phase7_Prompt03_Runtime_Security_Complete.zip`
- Existing Plugin API v1 supported Effect, Instrument and Theme only.
- Existing manager, manifest validation, adapter lifecycle and Worker/AudioWorklet runtime were retained.

## Gaps addressed
- No first-class MIDI processor, analysis, utility or UI extension manifest contracts.
- MIDI clips had no plugin processing pipeline shared by playback and offline bounce.
- Analysis tools were registered only in the built-in AI registry.
- No public callable utility registry or host UI extension slot existed.

## Scope and safety
- Added four browser Plugin API types; no native VST/VST3/AU claims.
- New callback-based plugin types execute as trusted main-thread code; they are not sandboxed.
- MIDI processors receive copied note data and validated outputs. A processor failure is reported and skipped for that pass.
- The bundled octave-transpose processor is disabled by default to avoid changing existing MIDI sessions unexpectedly.
- Existing Effect, Instrument, Theme, Worker and AudioWorklet behavior was preserved.
- No CSS redesign, project schema migration, paid API or local AI runtime was added.
