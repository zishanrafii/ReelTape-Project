# Phase 7 Prompt 01 — Audit

## Starting point
Base archive: `ReelTape_Phase6_Prompt05_Mixing_Reliability_Complete.zip`.

## Existing architecture found
- Central `PluginManager` already owns registration, activation, deactivation, removal, persistence, and events.
- Type adapters bridge effects, instruments, and themes into existing ReelTape registries.
- Effect DSP can use AudioWorklet; instrument patch data can be computed in a Worker.
- Custom module URLs execute with full page privileges; regular `create`/`make` callbacks are also trusted page code.
- Missing plugin effects are already skipped safely by the mixer and their saved descriptors are retained.

## Gaps addressed
- No explicit public API or manifest version contract.
- No semantic-version validation or host API compatibility check.
- Existing manifests were not normalized/stored with host API metadata.
- Effect parameter schemas allowed duplicate/invalid ranges.
- Effect/instrument manifests did not enforce exactly one implementation path.
- No reusable authoring/parameter-validation SDK helper.
- Plugin Manager did not disclose its API/runtime version.

## Constraints
No redesign/CSS changes, project format migration, paid service, local AI runtime, or native VST/AU claims.
