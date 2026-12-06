# Phase 3, Prompt 03 (+ 03.1): Large Audio Storage Architecture, Safe Database Migration, Committed Asset Identity Guard

Starting point: `ReelTape_Project_phase3_prompt02.zip` (137 passing tests). Every number below was produced by running the code; commands and counts are in `docs/TEST_RESULTS.md`.

## 0. Read this first: a correction to the premise

The Phase 3 audit (and this task's brief) stated that Chromium cannot save a project record of 128 MB or more ("`InvalidStateError`"). **Re-testing shows that is only true in an ephemeral (incognito-style) browser profile**, which is what the audit harness used:

| Same Chromium 157, one IndexedDB record holding N MB of audio | 100 | 128 | 160 | 256 | 384 | 512 |
|---|---|---|---|---|---|---|
| Ephemeral/private profile | saved | **fails** | **fails** | **fails** | n/t | n/t |
| Normal persistent profile | saved | saved | saved | saved | saved | saved |

(The `InvalidStateError` in the audit was a secondary symptom: the transaction had already aborted from a storage cap, and the old code then called `objectStore()` on the dead transaction.) So there was **no universal 128 MB record-size bug to fix**. What the old layout really had is the list of problems in section 1, and the new design fixes those. I verified the real benefit rather than assuming it (section 9). Firefox, Safari and mobile record/quota limits were **not** tested here and may differ; chunking keeps ReelTape well below any plausible per-record limit regardless.

## 0b. Prompt 03.1 correction: committed asset identity guard

**The bug (reproduced from an independent review, then reproduced again here before fixing it).** Save a project with asset `same-id` (4096 bytes, payload A), then save it again with the same id and size but payload B. The second save succeeded and the stored audio stayed A. Measured before the fix: `threw: null`, `stored audio is A: true | is B: false`.

**Root cause.** `stageForRecord()` treated an id that was already `committed` as "this asset is already stored" and only compared the **size** (`byteLength`). Same id + same size therefore skipped staging without ever looking at the bytes. The size check stood in for an identity check that did not exist.

**The fix.**
- **Identity = (size, CRC-32).** The store already records both for every committed asset, so the stored side of the comparison is the metadata read the save already did. A new module, `src/storage/fingerprint.js`, produces the fingerprint of the *source*.
- **Check ALL committed ids first, write nothing until they all pass.** `stageForRecord()` is now two-phase: phase 1 compares every source whose id is already committed; only if there is no conflict does phase 2 stage the genuinely new assets. A rejected save therefore leaves no staged chunks, no staging rows and no new assets (tested: even a new asset listed *before* the conflicting one is not staged).
- **Three outcomes for a committed id:** identical fingerprint → reuse, zero writes; different size → `AssetError('size-conflict')` (existing behaviour, unchanged); same size, different content → `AssetError('content-conflict')` (new). The message is actionable ("ReelTape never overwrites stored audio, so nothing was saved or changed and your last saved project is intact. If this project came from an imported file, import it again; otherwise export a .rtzip backup of the open project and reopen it.") and lists every conflicting asset.
- **Policy: reject by default, remap only where the data is external.** Autosave, manual save, version snapshots, duplicate and migration reject. Imports (`importProjectFile`) and full-backup restore pass `onConflict: 'remap'`: the clashing audio is stored under a deterministic content-derived id (`<id>~<crc32hex>`, with `-1`, `-2` … if that is taken by yet other audio), every `audioRef` is updated, the existing asset is never touched, and a repeat import is idempotent (same new id, zero writes). Rationale: a conflict inside the app can only be a bug and should fail loudly without losing data; an imported file is the one realistic source of a clash and should import correctly instead of failing or, as before, silently playing someone else's audio.
- **Defence in depth:** `stageAsset()` itself refuses to touch a committed id when the size, or a checksum supplied by the caller, differs.
- **No retry loop:** the save-status classifier treats `content-conflict`/`size-conflict` as non-retryable and shows the actionable text instead of a generic message (a deterministic conflict must not be retried every few seconds).

**What is trusted, what is hashed (and why).**
| Source | How its identity is established | Cost per save when the id is already committed |
|---|---|---|
| `Blob` already fingerprinted (staged earlier this session, or loaded from storage and verified) | per-Blob cache (`WeakMap`; Blobs are immutable) | 0 bytes hashed |
| store-hydrated lazy entry (`read()/readBlob()` + stored `crc32`) | it *is* the committed asset by construction; stored CRC trusted | 0 bytes hashed |
| `Blob` not seen before (e.g. read from an imported file) | hashed once, then cached | one pass over the asset, once |
| `ArrayBuffer` / `data` | hashed **every time** (mutable: a cached value could be stale; tested with an in-place edit) | one pass over the asset, every save |
| a `crc32` merely *claimed* by an imported file | **never trusted** as identity (a forged value could make different bytes look like an existing asset); only used to verify bytes while staging | the bytes are hashed |

Assets loaded by `restoreProjectTracks` remember their verified stored fingerprint on the live Blob, and assets staged by a save remember theirs, so the normal path (record, open, edit lyrics, autosave) hashes nothing.

**Measured (real Chromium 157, persistent profile, 100 MB asset, executed in this verification):** cached resave **2 ms, 0 MB hashed**; a brand-new Blob with identical bytes 539 ms (100 MB hashed once) then 2 ms; `ArrayBuffer` source 252 ms and 100 MB hashed on every save; store-hydrated project 2 ms, 0 MB hashed. Six autosaves of an unchanged project: 0 chunk writes, 0 chunk reads, 0 bytes hashed (Node test and real-IndexedDB check). In the real app, an autosave after a lyrics edit still writes 0 chunks (browser check F7).

**Behaviour that did not change:** committed assets are immutable; identical audio is shared by versions, duplicates and other projects (zero writes); migration still derives a new id for a legacy asset whose id clashes (identical bytes are shared, different bytes or size get their own id); `.rtzip` layout, ZIP integrity and the commit protocol are as in section 4.

**Tests added (`tests/assetIdentity.test.js`, 24):** identical bytes reused with zero chunk writes and zero chunk reads (same Blob, new Blob, `ArrayBuffer`, with a claimed checksum); one-bit differences at the first byte, last byte, a chunk boundary and mid-chunk are rejected with the actionable error, with nothing written; completely different bytes rejected; a *forged* checksum rejected; the low-level guard; remap stores the new id, updates references, leaves the old asset intact and is idempotent; remap candidate collision; different size keeps `size-conflict` (and remaps when opted in); a conflicting save leaves record, audio and asset list untouched and stages nothing (new asset listed first); conflicting version snapshot rejected; multiple conflicts reported; versions/duplicates/other projects share the asset and a later conflict cannot touch what they hold; migration collisions (same size, different size, identical); autosave steady state (zero writes, zero hashing) including after opening a stored project through `restoreProjectTracks`; fresh Blob hashed once; `ArrayBuffer` hashed every time and an in-place edit is caught; `.rtzip` re-import writes nothing and a clashing file is rejected by default and imported correctly with remap; full-backup restore into a library with clashing ids; the status layer shows the actionable message and schedules no retry.
**Mutation testing of the guard:** 13 variants of the bug (size-only check, size check removed, `stageAsset` guard removed, claimed checksum trusted, conflicts checked after staging, fingerprint not remembered after staging, remap not updating references, `ArrayBuffer` fingerprint cached, default policy remap, loaded fingerprint not remembered, lazy entries always hashed, remap collision ignored, no per-Blob cache, backup restore without remap). One initially survived (the `ArrayBuffer` caching mutant: my test edited the buffer before any fingerprint existed, so a wrong cache could not be stale); the test was corrected and all 13 are now killed.

## 1. Previous architecture (Prompt 02 and earlier)
- IndexedDB `reeltape-db` v3: `projects`, `versions`, `projectMeta`.
- A project record held metadata **and every audio byte** (`project.audio[] = {id, mimeType, data: ArrayBuffer}`); each version snapshot was another full copy (up to 20).
- `serializeProject` converted every asset to an `ArrayBuffer` on every autosave and rewrote the whole record. Unchanged audio was rewritten every time.
- Whole-project reads for open, export, duplicate, backup (all projects in memory at once).
- No integrity information; one failed write could only be "all or nothing" for the record, and nothing protected against partial/quota failures beyond the single transaction.
- `openDb()` opened a new connection on every call and never closed it.

## 2. New architecture
Audio bytes live **outside** project records, as immutable, chunked, checksummed assets.

| Store | Key | Holds |
|---|---|---|
| `projects` | `id` | small record: metadata, tracks, lyrics, MIDI state, `audioAssets[]` references `{id, mimeType, byteLength, crc32}`, derived `assetIds[]`, `storageVersion: 2` |
| `versions` | `versionId` | same shape + `projectId`, `snapshotAt`; references **the same assets** (no bytes copied) |
| `projectMeta` | `id` | unchanged Hub summaries |
| `audioAssets` | `id` | `{id, mimeType, byteLength, chunkSize, chunkCount, crc32, state: 'staging'\|'committed', complete, createdAt, stagedAt, verifiedAt, committedAt}` |
| `audioChunks` | `[assetId, index]` | `{assetId, index, data: ArrayBuffer ≤ chunkSize, crc}` |

- **Chunk size 8 MiB**, stored per asset (`chunkSize`), so readers never assume it. Chunks are `ArrayBuffer`s, not Blobs (Safari/iOS Blob-in-IndexedDB has a history of problems; `ArrayBuffer` is the portable choice). A single huge asset is therefore also split: 256 MB = 33 chunk rows, never one 256 MB value.
- **Integrity:** CRC-32 per chunk and for the whole asset, chunk count and exact sizes; checked on write (read-back) and on every read.
- **Identity:** assets are immutable and identified by id; the same id always means the same bytes. This is what makes unchanged-audio skipping, version sharing, duplication and idempotent migration possible. The MIDI sampler sample is an asset too (content-derived id `sampler-<crc>-<len>`).
- **Indexes:** `byAsset` (multiEntry on `assetIds`, on `projects` and `versions`) answers "is this asset still referenced?" without loading records; `byStorage` (records carrying `storageVersion`) counts/lists legacy records without loading them.
- One shared IndexedDB connection (`idb.js`) replaces the per-call leak.

New code: `src/storage/idb.js` (connection, schema, transaction helper, locks), `audioStore.js` (stage/verify/read/GC/recovery/report), `migration.js`, `crc32.js`; rewritten `projectStore.js`, `backup.js`; `src/export/zipReader.js`.

## 3. Database schema changes (v3 → v4)
The v4 upgrade **only adds** `audioAssets`, `audioChunks` and the four indexes. It migrates no data and does not rewrite any record, so it is quick and cannot fail halfway through a big conversion. (Creating the `byAsset`/`byStorage` indexes on the existing `projects` store makes the browser scan existing records once; verified on a real v3 database in Chromium, not measured with a very large legacy library.) A v3 database seeded with legacy data is opened, upgraded and migrated in `tests/browser` (F2) and in the real app (F9).

## 4. Commit protocol (exact)
`saveProject(project)` and `saveVersionSnapshot(project)`, under a per-project lock:
1. **Gather** the audio the record needs: `project.audio[]` (blob / inline data / lazy) plus the MIDI sampler sample; inline legacy track blobs are externalized.
2. **Check identity, skip committed assets:** one metadata read per asset id. An id that is already `committed` is compared by (size, CRC-32) with the source (section 0b). Identical = not read or written; different size or content = the save is rejected (or, for imports, remapped to a new id) **before anything is staged**; a committed asset is never overwritten.
3. **Stage** each remaining asset: write its metadata as `staging`, then write chunks in batches of ≤ 32 MiB (several small transactions, each also bumps a `stagedAt` heartbeat), computing per-chunk and whole-asset CRCs while streaming from the Blob (no giant `ArrayBuffer`).
4. **Verify**: read every chunk back and check index continuity, sizes, per-chunk CRC and the whole-asset CRC; set `complete: true`. On any failure the partial asset is deleted (freeing quota) and the save fails.
5. **Commit, ONE small `strict`-durability transaction** over `[projects|versions, audioAssets, projectMeta]`: re-read every referenced asset (missing → abort), flip `staging → committed`, `put` the record and Hub summary. All or nothing.
6. **Obsolete assets are never deleted here.** They become eligible for reference-counted GC afterwards.
Until step 5 commits, the previous record and its assets are untouched and fully usable. Two recoverable failures get exactly one automatic second attempt: an asset removed by GC between staging and commit, and a quota error (after a cleanup pass).

## 5. Crash and failure recovery
- A **staging asset is never valid**: readers refuse it (`not-committed`), commit requires `complete`, and records cannot reference it until the commit transaction flips it.
- Crash/quota/abort **while writing chunks** → old record intact; the partial asset is cleaned immediately on a handled failure, or by `recoverStorage()` at the next start (stale = no heartbeat for 30 minutes and not being written by this tab).
- Crash **at the commit** → the transaction rolls back atomically, including the asset state flips; the verified staged asset is **reused** by the retry (its CRC is recomputed from the source and compared, so different bytes under the same id are rewritten) instead of being rewritten.
- **Orphan chunks** (chunk rows without an asset row) are found and removed by GC. Deleting an asset removes its chunks and its row in one transaction.
- **Failed cleanup** never loses data and never fails the caller: each GC batch is one transaction (all-or-nothing), errors are collected, and the next run finishes the job. `deleteProject` still reports success when only its cleanup fails.
- A save that never settles is turned into an error by the existing Prompt 02 watchdog; a project lock stops a second save from running concurrently with it.

## 6. Asset reference management
- Reference = presence in a project or version record's `assetIds`. `collectGarbage()` deletes only (a) committed assets with **zero** references in `projects` + `versions`, (b) abandoned staging assets, (c) orphan chunks. It skips assets this tab is currently writing.
- The reference check is **repeated inside the delete transaction**, so a commit that re-references an asset (undo) cannot race with its deletion. Tested with interleavings against both the in-memory fake and real IndexedDB.
- Deleting a version or project, or pruning past the 20-version limit, removes only record rows and then runs GC; an asset still used by the current project **or any other version or another project (duplicates share assets)** is kept.

## 7. Migration strategy
- **Lazy, per record, never inside the upgrade.** Legacy = a record without `storageVersion`.
- Handles both legacy shapes: `project.audio[]` with inline `data` (Phase 0.6+) and pre-0.6 `tracks[i].blob` (ids `legacy-<key>-<i>`), plus inline sampler audio; both project records and version snapshots.
- Each record: read under the project lock → stage its assets (deterministic ids ⇒ idempotent) → one commit transaction replaces the legacy record with the converted one. The legacy record is the authority until that commit.
- Original bytes are copied unchanged; `updatedAt` and the Hub summary are untouched; assets with the same id **and** same bytes are shared (stored once); the same id with different bytes gets a content-derived id and its references are remapped (never overwritten).
- A failing record never stops the others; it stays legacy (fully readable) and is retried next start. Status is available (`getMigrationStatus`) and shown in the Storage panel; the app runs it ~3 s after load, waits while a recording is in progress, and a project that is open and autosaving is migrated implicitly by its own save.
- Legacy projects open, list, duplicate, export and back up **before** being migrated (verified in Chromium with a real v3 library, F2 and F9).

## 8. Version history, import/export, backup
- **Versions** keep references to the assets they need; restore returns the correct bytes; the 20-version cap holds; the pre-restore snapshot of an already-stored project writes **0** chunks; the Prompt 02 restore flow is covered with the real store (a version with a damaged asset is refused and nothing changes).
- **`.rtzip` is unchanged and portable**: same layout (`project.json`, `audio/N.ext`, `midi/sampler.wav`, `README.txt`); no `assetIds`, `storageVersion`, chunk or CRC fields leak into it (a test caught the sampler sample leaking as a stray `audio/3.bin`, now fixed). Verified with the system `unzip -t` and against `.rtzip` files produced by the **original Phase 2 code** (checked-in fixtures, both format 1 and format 2). Export/import work across devices with different chunk sizes. Moving a project between desktop and Android = export on one, import on the other; not tested on an actual Android device.
- **Export is streaming**: audio goes into the archive as Blob parts with the CRC taken from storage; **import is lazy**: audio stays on disk as Blob slices and is checksum-verified while being stored. A damaged archive fails the import with nothing half-stored.
- New clear errors: truncated/garbage files, DEFLATE-compressed ZIPs, ZIP64 markers, project over 4 GB (explicit `ZipLimitError` instead of the previous silent 32-bit wraparound).
- **Missing audio on export**: refuse by default; the app uses `skip`, which exports everything else and names what was left out (toast + `backup-warnings.json`).
- **Full backup** hydrates and streams one project at a time (previously all projects in memory); **restore** isolates failures per project and returns `{restored, failed[]}`; favourites are restored. Existing ids are still overwritten (documented, unchanged). Version history is not part of a backup (unchanged).

## 9. Performance (real IndexedDB, persistent Chromium profile, 1 CPU)
| Project | save | read back + byte compare | resave unchanged | export (zip) | import | chunk rows | record size |
|---|---|---|---|---|---|---|---|
| 100 MB (1 asset) | 2.6 s | 2.6 s | 30 ms, **0 writes** | 1.1 s | 2.2 s | 13 | 283 B |
| 128 MB | 2.9 s | 2.6 s | 3 ms, 0 writes | 1.3 s | 2.5 s | 17 | 283 B |
| 160 MB | 3.7 s | 3.0 s | 4 ms, 0 writes | 1.5 s | 3.2 s | 21 | 284 B |
| 256 MB (1 asset) | 5.9 s | 4.5 s | 3 ms, 0 writes | 2.8 s | 5.3 s | 33 | 284 B |
| 256 MB (4 × 64 MB) | 6.0 s | 4.8 s | 16 ms, 0 writes | 2.8 s | 5.1 s | 36 | 729 B |

Every case also verified a full integrity scan, a version snapshot (0 writes), CRC-checked export, import into a new project with byte-identical audio, and deletion that returned all storage.

**Write amplification, 150 MB project (incompressible audio, both layouts measured the same way):**
| | old layout | new layout |
|---|---|---|
| 5 autosaves of an unchanged project | 3.4 s, ~750 MB written | **10 ms, 0 bytes** |
| 5 version snapshots | 3.5 s | **28 ms, 0 bytes** |
| storage used (project + 5 versions) | 900 MB | **150 MB** |
(An early run of the old-layout side used zero-filled buffers, which the storage engine compresses to almost nothing; that invalid measurement was discarded and redone.)

**Private/ephemeral profile (same Chromium, one project, chunked):** saves 128, 160 and 200 MB and reads them back identically; 230 MB and above fail with a clean `QuotaExceededError` that leaves no leftover assets and the previous state intact. That profile's total storage cap is a browser limit; the design reports it rather than hiding it.

Other measures: the Hub listing reads no audio (asserted by read counters); opening a project reads no audio bytes until a track is decoded, one asset at a time; export/backup never hold all audio as `ArrayBuffer`s. **Web Audio decoding still needs the encoded asset plus the decoded PCM in memory** (stereo float32 ≈ 21 MB per minute at 44.1 kHz): improved persistence does not mean unlimited playback; low-memory devices were not tested.

## 10. Modified and added files (exact; generated by `diff -rq` against the two baseline ZIPs)
### Prompt 03.1 only (against the Prompt 03 ZIP, `ReelTape_Project_phase3_prompt03.zip`)
**Modified (13):** `docs/DEVELOPMENT_BACKLOG.md`, `docs/FEATURE_STATUS.md`, `docs/PHASE_3_PROMPT_02_REPORT.md`, `docs/PHASE_3_PROMPT_03_REPORT.md`, `docs/TECHNICAL_DEBT.md`, `docs/TEST_RESULTS.md`, `src/app.js`, `src/storage/audioAssets.js`, `src/storage/audioStore.js`, `src/storage/backup.js`, `src/storage/projectStore.js`, `src/storage/saveErrors.js`, `tests/browser/phase3-prompt03.browser.mjs`

**Added (2):** `src/storage/fingerprint.js`, `tests/assetIdentity.test.js`

**Removed (0):** none

### Cumulative, Prompt 03 + 03.1 (against the Prompt 02 ZIP, `ReelTape_Project_phase3_prompt02.zip`)
**Modified (16):** `README.md`, `docs/DEVELOPMENT_BACKLOG.md`, `docs/FEATURE_STATUS.md`, `docs/PHASE_3_AUDIT.md`, `docs/PHASE_3_PROMPT_02_REPORT.md`, `docs/TECHNICAL_DEBT.md`, `docs/TEST_RESULTS.md`, `index.html`, `src/app.js`, `src/export/projectZip.js`, `src/export/zipWriter.js`, `src/storage/audioAssets.js`, `src/storage/backup.js`, `src/storage/projectStore.js`, `src/storage/saveErrors.js`, `tests/browser/phase3-prompt02.browser.mjs`

**Added (17):** `docs/PHASE_3_PROMPT_03_REPORT.md`, `src/export/zipReader.js`, `src/storage/audioStore.js`, `src/storage/crc32.js`, `src/storage/fingerprint.js`, `src/storage/idb.js`, `src/storage/migration.js`, `tests/assetIdentity.test.js`, `tests/audioStorage.test.js`, `tests/browser/phase3-prompt03.browser.mjs`, `tests/browser/storageBrowserLib.js`, `tests/fixtures/phase2-format1.rtzip`, `tests/fixtures/phase2-format2.rtzip`, `tests/helpers/memoryIdb.js`, `tests/helpers/storageEnv.js`, `tests/storageImportExport.test.js`, `tests/storageMigration.test.js`

**Removed (0):** none

Notes: `tests/browser/phase3-prompt02.browser.mjs` is listed as modified in the cumulative list (4 s test tone) and not in the 03.1-only list because the Prompt 03 ZIP already contained the modification. `README.md` was modified in Prompt 03 (storage section). The inventory is a byte comparison of the extracted trees and excludes `.git` and `node_modules`; the report itself is part of it.

## 11. Tests and actual results

### 11a. Executed in the Prompt 03.1 verification (fresh extraction of the final candidate build, no `node_modules`, no network)
| Command | Result |
|---|---|
| `npm test` | exit 0; **227 tests, 227 pass, 0 fail, 0 skipped**. Per file: assetIdentity 24, audioInit 6, audioPersistence 16, audioStorage 33, autosaveReliability 18, designSystemLogic 8, designTokens 9, escaping 4, lyricsChords 16, microphone 9, midiPersistence 8, missingPlugin 11, projectHub 21, storageImportExport 16, storageMigration 17, versionRestore 11 (sums to 227). The 137 tests that existed before Prompt 03 are present and unmodified. |
| `node --check` on every `.js`/`.mjs` (src incl. vendor, tests, e2e, public, docs/validation) | 151 files, 0 failures |
| `npm ci` | **failed**: `ENOTFOUND registry.npmjs.org` (no network), so dependencies were not installed |
| `npm run build` | **not executed successfully**: exit 127, `vite: not found`. **The production build has not been run or verified in this or any earlier phase of this work.** |
| ESLint, `@playwright/test`, `e2e/phase05.spec.js` | not run (packages cannot be installed) |
| `node tests/browser/phase3-prompt03.browser.mjs functional` (real Chromium 157, real IndexedDB, real app) | **43/43** (37 earlier checks + 6 new identity checks, F10) |
| `node tests/browser/phase3-prompt03.browser.mjs large` (persistent profile) | **6/6**: 100/128/160/256 MB single asset and 4 x 64 MB, plus the old-layout contrast. Save times 2.2 / 2.9 / 3.6 / 5.5 / 5.1 s; resave of unchanged audio 4 / 3 / 3 / 2 / 4 ms with 0 chunk writes; every case byte-identical on read-back, integrity scan, 0-write version snapshot, CRC-checked export, byte-identical import, storage returned on delete |
| `node tests/browser/phase3-prompt02.browser.mjs` | **48/48 - see the note below: this script is NOT unchanged** |
| ad-hoc probe (not in the repo): identity-check cost for a 100 MB asset | cached resave 2 ms / 0 MB hashed; new identical Blob 539 ms (100 MB hashed once), then 2 ms; `ArrayBuffer` 252 ms every save; hydrated project 2 ms / 0 MB hashed |
| mutation test of the identity guard (copies of the tree with one bug re-introduced) | 13 variants; 12 killed at first, 1 survived (test gap, fixed), **13/13 killed** |
All of the above were run by me, in this sandbox, in this session. "Executed" here does not mean reviewed or reproduced by anyone else; the original bug report came from an independent review, which I reproduced myself before fixing it.

**The Prompt 02 browser script was modified.** Relative to the Prompt 02 ZIP, `tests/browser/phase3-prompt02.browser.mjs` differs in one line: the seeded test tone was lengthened from 1 second to 4 seconds (`new OfflineAudioContext(1, sr * 4, sr)`) to remove a timing race in the check *"T4 playback starts although the plugin is missing"*, which asserts the play button shows "playing" 900 ms after pressing Play (a 1 s clip can finish first on a loaded machine). The assertion text and logic are unchanged. History: 48/48 with the 1 s tone in Prompt 02; in Prompt 03, 48/48 in the working tree after the storage wiring, then **47/48** in the first fresh-extraction run (that one check), then 48/48 after the adjustment; in 03.1, 48/48 from a fresh extraction, with the adjusted script. The failure was not reproduced on demand; "timing race" is my judgement from the 1 s clip and 900 ms wait, not something I proved. The earlier Prompt 03 report called this script "unchanged"; that was wrong, and the Prompt 03 ZIP already contained the modified version (which is why it shows no difference against the Prompt 03 ZIP, but does against the Prompt 02 ZIP).

### 11b. Reported from the Prompt 03 session, NOT re-executed in 03.1
- 20 storage mutants (re-introducing one bug each), all killed after 3 test gaps were closed (the 03.1 mutation run above covers the identity guard only).
- The measurements that corrected the audit's premise (old single-record layout in ephemeral vs persistent profiles; new layout in the ephemeral profile saving up to 200 MB and failing cleanly at 230 MB and above) and the write-amplification comparison (150 MB project, old vs new). These came from throw-away scripts that are not in the repository.
- Browser/OS coverage not obtained at all: Firefox, Safari/iOS, Android, two tabs, power loss, low-memory playback.
- The browser verification scripts are not part of `npm test` and are not run by any CI; the in-memory IndexedDB used by the Node tests is cross-checked against real IndexedDB only by those scripts.

## 12. Remaining limitations (honest list)
- **Not tested:** Firefox, Safari/iOS, a real Android device, two simultaneous tabs (Web Locks are used when present), power loss (chunk writes use relaxed durability; only the commit uses `strict`), very large legacy libraries during the index build, low-memory playback.
- **Memory:** the in-memory asset registry keeps the Blob of every loaded asset (as before); decoding is the real memory limit.
- **`.rtzip` is capped at 4 GB** per file/archive (no ZIP64), now with an explicit error. Full backup shares that cap.
- **Downgrade:** an older ReelTape build cannot open a v4 database (IndexedDB `VersionError`); move projects with `.rtzip`.
- Cleanup is conservative: abandoned staging is removed after 30 minutes (10 via "Free unused space"); background cleanup after saves runs at most once a minute.
- No per-asset progress bar during a large save (the status badge shows "Saving…"); no UI yet to delete a single version (`deleteVersion` exists in the store).
- Private/ephemeral browser profiles have a total cap (~200–230 MB measured here); that is reported as a storage-full error, not worked around.
- Legacy version rows still load fully when listed until migrated.
- Full-library restore still overwrites matching ids (unchanged behavior).
- **Identity relies on CRC-32** (32 bits, not cryptographic). A deliberate collision, or a 1-in-4-billion accident with the same id and size, would be treated as identical. Backlog P2-18 (SHA-256 where available) addresses this.
- **Cost of the guard:** `ArrayBuffer` sources are hashed on every save (only the legacy/import path uses them); a Blob that has not been fingerprinted yet is hashed once per session; importing a file whose asset ids already exist reads those assets once to compare them.
- **Remap changes ids on import:** a clashing imported asset is stored under a new id (the project plays correctly); the original id is not preserved for it. A conflict inside the app is rejected and needs manual action (export a `.rtzip` and reopen); there is no automatic repair UI.
- **Production build never run** (dependencies cannot be installed offline); ESLint and Playwright Test likewise.
