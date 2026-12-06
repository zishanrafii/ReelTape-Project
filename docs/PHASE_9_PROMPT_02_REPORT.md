# Phase 9 Prompt 02 — Advanced Stem Export Report

## Implemented
- Replaced the basic all-tracks ZIP export with a configurable batch stem exporter.
- Individual selected track stems and group-bus stems (group buses only; aux buses excluded).
- Per-track `stemCategory` metadata (`instrument`, `vocal`, `other`) is serialized with the project and normalized on restore.
- Instrument and vocal aggregate stems combine tracks explicitly assigned to those categories; no name guessing or AI separation is claimed.
- Selected timeline region is validated and applied to offline rendering.
- Filename template supports `{project}`, `{stem}`, `{type}`, `{index}`; output names are sanitized and collisions receive deterministic suffixes.
- Offline stem rendering includes trim/fades, track input/output gain, track inserts, track volume/pan automation, and group-bus inserts/gain/volume automation for group bus exports.
- Existing format encoder and ZIP writer are reused; no paid API, remote upload, or new codec dependency.
- Existing redesign and CSS are preserved.

## Verification
- Focused tests: 7 passed, 0 failed.
- Full `npm test`: 436 passed, 0 failed (429 baseline + 7 focused tests). JavaScript syntax: 203 JS/MJS files passed, 0 failed. Fresh-extraction rerun and ZIP integrity passed. Production build was attempted but blocked because `vite` is not installed (`vite: not found`, exit 127); no dependencies were downloaded.
- Production build and real-browser audio audition are not claimed unless separately verified.

## Known limitations
- Instrument/vocal aggregate stems require explicit manual classification.
- Individual track stems are pre-group-bus outputs; group bus FX are included in the separate group-bus stem.
- Aux sends and sidechain-dependent signal interactions are not independently represented in isolated track stems.
- Selected-region automation schedules retain the existing automation lane's absolute timeline semantics; no destructive edits are made to source tracks. Real browser/device audition and codec QA are not verified.
- Codec limitations from Phase 9 Prompt 01 remain unchanged.
