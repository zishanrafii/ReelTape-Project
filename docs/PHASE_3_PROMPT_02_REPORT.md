# Phase 3, Prompt 02: Critical Bug Fixes & Data Integrity: Report

Baseline: the Phase 3 audit ZIP (Phase 2 source, 81 passing tests). Every claim below was checked by running code; commands and counts are in `docs/TEST_RESULTS.md`.

## 1. Problems fixed
| Task | Problem (from the audit) | Status |
|---|---|---|
| 1 | Inline chords (`lineChords`) were lost on save, reload, export, import and version restore, and editing them never marked the project modified | **Fixed and verified end to end** |
| 2 | Placing the first chord on a chordless lyrics line threw `TypeError: Cannot read properties of undefined (reading 'text')` | **Fixed and verified** |
| 3 | "Reading mode" re-parsed unchanged lyrics, wiping all line/word timestamps and chords | **Fixed and verified** |
| 4 | A missing/disabled plugin effect rejected playback **and** export for the whole project | **Fixed and verified** (live + offline) |
| 5 | Autosave failures were unhandled rejections with no feedback, no retry, no quota detection, no persistent-storage request | **Fixed and verified** |
| 6 | Version restore had no pre-restore snapshot, no validation, no failure handling, and could leave a half-loaded workspace | **Fixed and verified** |

Three further defects were found while doing this work and fixed because they sit directly on these paths:
- **Switching projects while a save was failing silently discarded the unsaved work.** `flushCurrentProject()` threw and the caller's `catch` called `resetWorkspace()`. It now asks first (default: stay).
- **`saveVersionSnapshot` never settled when the transaction aborted (e.g. quota).** `onabort` was missing, so version snapshots could hang forever. Fixed in `projectStore.js` (2 lines).
- **The FX rack hid effects whose plugin was unavailable**, so the user could neither see nor remove them. It now shows an "Unavailable" card.

## 2. Root causes
1. **Chords:** `serializeProject`, `projectSignature` and `openProject` each enumerated lyrics fields by hand and omitted `lineChords`. The `.rtzip` code passes `lyrics` through whole, so it needed no change once the field was serialized. The logic lived inside the un-importable `app.js`, so no test could see it.
2. **First chord:** `renderLineWithChords` emitted `data-line-idx` only on lines that already had chords; the click handler read it from the lyric `<div>` itself. A chordless line therefore gave `parseInt(undefined)` = `NaN` and `lines[NaN].text` threw.
3. **Reading mode:** the button always called `setFromRawText()`, which rebuilds every line with `time:null` and empties `lineChords`.
4. **Missing plugin:** `createEffect` threw for any type not in `EFFECT_REGISTRY`, and `Mixer.playFrom`/`renderMixdown` awaited it with no guard. The registry is a plain object, so even `constructor`/`toString` resolved to inherited functions.
5. **Autosave:** timers/event handlers called an async `saveNow()` with no `catch`; `AutoSaver`'s methods were overridden from `app.js`, so the class had no error model at all.
6. **Restore:** `openProject` mutated live state step by step (`mixer.tracks = []` early, async decodes later) and the restore handler had no `catch` and no safety snapshot.

## 3. What changed (by task)
- **Task 1:** `LyricsDoc.toJSON()` (adds `lineChords`; omits empty lists so there are no phantom diffs), `loadState()` + `sanitizeLyricsState()` (repairs/reports damaged data, older projects load with `{}`), `serializeProject` and `projectSignature` now use `toJSON()`. Chord edits call `autoSaver.markDirty()` ("Unsaved changes", saved after ~1.5 s).
- **Task 2:** `data-line-idx` is always emitted; `ChordEditor.lineIdxFromElement()` finds the line from the nearest `[data-line-idx]` ancestor and validates it against the document; `posFromFraction()`, validated `addChord`/`removeChord`/`moveChord` (return booleans, reject bad input, never stack two chords on one position). Click position is now measured against the text's rendered width instead of the full-width row.
- **Task 3:** `LyricsDoc.syncText()`: no-op when text is unchanged (ignoring trimmed whitespace); otherwise an LCS line alignment keeps line times, word times and chords for lines that survive or move; an edited-in-place line keeps its time and clamped chords, and keeps word stamps only when the word/space structure is unchanged.
- **Task 4:** `hasEffectType()` (own-property lookup), `buildEffectChain()` skips unavailable/failing effects and returns `skipped`, keeping `instances` index-aligned (the FX rack addresses live effects by index). `Mixer.onEffectsSkipped` + `describeSkippedEffects()` produce the warning (once per effect per project for playback; every time for an export). The project's inserts are never modified.
- **Task 5:** `AutoSaver` rewritten around one guarded runner (never rejects; watchdog; no overlapping saves), a status model (`idle|dirty|saving|saved|error`), `classifySaveError()` (quota / too-large / storage-blocked / unknown), backoff retry, manual retry, one-time `navigator.storage.persist()` after the first successful save, header status badge + Retry button.
- **Task 6:** `restoreVersionSafely()` runs load, validate, prepare (decode off to the side), **snapshot current**, commit, persist, in that order. `openProject` is split into `prepareProject` (no live change) and `commitProject` (synchronous, rolls back on throw). Restore is strict: any undecodable track aborts it.

## 4. Files modified / added (diff against the original ZIP)
Modified: `src/app.js` (+279/-97), `src/lyrics/lyrics.js` (+164), `src/lyrics/chordEditor.js` (+43/-8), `src/effects/index.js` (+43/-10), `src/mixer/mixer.js` (+25), `src/storage/autosave.js` (+182/-43), `src/storage/projectStore.js` (+2), `index.html` (+2), `src/css/components.css` (+8).
Added source: `src/storage/saveErrors.js`, `src/storage/persistence.js`, `src/storage/versionRestore.js`, `src/effects/skipMessages.js`.
Added tests: `tests/lyricsChords.test.js`, `tests/missingPlugin.test.js`, `tests/autosaveReliability.test.js`, `tests/versionRestore.test.js`, `tests/browser/phase3-prompt02.browser.mjs`.
Docs: this report; updated `FEATURE_STATUS.md`, `TECHNICAL_DEBT.md`, `DEVELOPMENT_BACKLOG.md`, `TEST_RESULTS.md`. No existing test was edited, removed or weakened.

## 5. Tests added
56 Node tests (`npm test`): Task 1-3 16, Task 4 11, Task 5 18, Task 6 11. Plus 48 end-to-end checks in real Chromium (`tests/browser/`, run separately, needs a browser).
Required scenarios: inline chord save/reload (Node + browser), first-chord placement (Node + browser, real click), Reading-mode timestamp preservation (Node + browser, real word tagging), missing-plugin playback (Node real `Mixer` + browser Play), missing-plugin offline render (Node + browser export of a real WAV), autosave failure (Node + browser with injected quota error), version-restore failure recovery (Node + browser with corrupt and undecodable versions).

## 6. Test execution results (actual)
- `npm test`: **137 tests, 137 pass, 0 fail** (81 original + 56 new; original per-file counts unchanged).
- Browser script on the final code: **48/48 checks pass**.
- **Do the tests detect the bugs?** The browser script against the *original* Phase 2 code fails at the first chord with the exact `TypeError`. 15 Node mutants and 3 browser mutants (each re-introduces one bug into a copy of the fixed code) were **all killed**.
- A test run caught two bugs in my own first implementation, both fixed: `classifySaveError` ignored an `audioBytes` attached to the error, and the discard prompt wrongly appeared when merely opening Home.
- Blocked as before (no network): `npm ci`, `vite build`, ESLint, Playwright Test. Firefox/Safari and real devices untested.

## 7. Remaining issues (honest list)
- **P0-01 is NOT fixed (by instruction):** projects with ≥128 MB of audio still cannot be saved. What changed is that this now produces a clear "too large to save in one piece" message and Retry/export guidance instead of silence. That classification is a heuristic (audio ≥96 MB plus an `InvalidStateError`-type error) and was verified in unit tests, **not** with a real 128 MB save in the browser (the browser test injects a quota error).
- Restoring a version while a *different* project is open flushes that project first (creating a record if it had unsaved content). Implemented, **not browser-tested**.
- The 20-version cap means the pre-restore snapshot can prune the oldest version (the restored one is already in memory, but disappears from the list).
- `openDb()` opens a new IndexedDB connection on every call and never closes it (pre-existing).
- Text typed in the lyrics editor is not part of the project signature until "Reading mode" is pressed (pre-existing); chord positions are character offsets keyed by line index.
- Opening a normal project is still partial-tolerant (undecodable tracks are skipped with a warning, as before); only **restore** is strict.
- The warning for an effect skipped during playback is shown once per effect per project per session; the "Retrying in N s" label is static, not a live countdown.
- All other audit findings (E1-E8, U4, U5, etc.) remain open; see the backlog.

## 8. Compatibility
- **Storage:** no IndexedDB schema change. `lyrics.lineChords` is an additive key. Old projects/versions/`.rtzip` files (no `lineChords`) open with empty chords. A project saved by this version and opened by the *old* app loads fine but the old app ignores and, on its next save, drops the chords.
- **Signatures** are in-memory only; the changed format affects nothing persisted.
- **APIs kept:** `AutoSaver(getSnapshot)` legacy constructor and `start/stop/saveNow/saveVersionNow`; `LyricsDoc.setFromRawText` (now explicit-only); `createEffect` still throws for direct callers. `buildEffectChain` now also returns `skipped`, and `instances` may contain `null`; every existing consumer already guards `live[index]` (verified by grep).
- **Behavior changes:** opening/restoring a project now stops playback first; the Hub "open"/"new" flows may show a confirm dialog if the open project failed to save; the Save button routes through the same guarded runner and status badge.

---
> **Later correction (Prompt 03 / 03.1):** `tests/browser/phase3-prompt02.browser.mjs` was modified after this report was written: its seeded test tone was lengthened from 1 s to 4 s to remove a timing race in the check "T4 playback starts although the plugin is missing" (assertion unchanged). The "48/48" above was obtained with the original 1 s script; with the modified script it also passes 48/48 (see `TEST_RESULTS.md`, Prompt 03.1).
