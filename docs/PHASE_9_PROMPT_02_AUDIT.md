# Phase 9 Prompt 02 — Advanced Stem Export Audit

## Starting point
- Base archive: `ReelTape_Phase9_Prompt01_Professional_Audio_Export_Complete.zip`.
- Existing `src/export/stems.js` exported every audio track independently, but did not support group-bus stems, category aggregates, selected timeline regions, selection/batch controls or configurable naming.
- Track render omitted insert FX, input/output gain and automation; stem metadata had no persisted user classification.
- Existing mixdown format encoders and ZIP writer are reused; no new codec dependency is introduced.

## Scope
- Individual selected track stems.
- Group-bus stems for actual `group` buses (aux buses are not treated as group stems).
- Explicit per-track `instrument` / `vocal` / `other` classification and aggregate category stems.
- Selected timeline region with validated start/end.
- Batch export to one ZIP.
- Filename template tokens `{project}`, `{stem}`, `{type}`, `{index}` with sanitization and collision suffixes.

## Boundaries
- Instrument/vocal groups are user-classified track groups, not AI source separation.
- The renderer applies track trim/fades, input gain, insert chain, fader/pan automation and output gain; group bus export additionally applies group-bus inserts, gain and volume automation.
- Auxiliary sends and sidechain interactions are not independently rendered into each stem. Individual track stems do not include the downstream group bus processing; export a group-bus stem when that processed group output is required.
- Existing format availability/limitations from Prompt 01 remain unchanged, including browser-dependent codecs and unavailable FLAC.
