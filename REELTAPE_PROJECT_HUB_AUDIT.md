# REELTAPE_PROJECT_HUB_AUDIT.md — Phase 2 pre-change audit + implementation notes

**Process note (honest):** the repository was read (project store, serialization, autosave, versions, import/export, tab system, theme/toast, Phase 0.5/0.6/1 docs) before any Hub code existed. This file was written down after the read-through and after the first drafts of the pure modules, and was updated as findings came in. Mid-phase the sandbox was reset twice and uncommitted work was lost; it was rebuilt from the Phase 1 zip and re-verified (numbers below are from the final re-run).

## 1. Project lifecycle as it actually was (before Phase 2)
| Stage | Real implementation |
|---|---|
| Startup | `app.js` bootstraps, `initTheme()`, **first screen = Record tab**; `refreshProjectsList()` fills the *Projects* tab. A fresh `projectId` (`makeId('project')`) and name `Untitled Song` live in module variables — **nothing is persisted until a save/autosave with content**. |
| New Project | `newProjectBtn` → native `confirm()` → resets `mixer.tracks/buses`, lyrics, MIDI (Phase 0.5), timeline, new id. Not persisted until content exists. No templates, no BPM choice. |
| Editing | module state: `mixer`, `lyricsDoc`, MIDI vars, `timeline.view`. |
| Autosave | `AutoSaver` timer (20 s) + `visibilitychange/pagehide`; **wrote on every tick regardless of changes** (so `updatedAt` = "last tick", not "last edit"); guard = *has tracks or MIDI* (lyrics-only projects were never autosaved; engine required). Versions every 5 min, **unconditionally**. |
| Snapshots | `saveVersionSnapshot(project)` → `versions` store (index `byProject`, keeps 20). |
| Export | `serializeProject()` → `buildProjectZip()` (Export tab); current project only. |
| Import | `readProjectZip` → `openProject` → `saveProject`; **same id ⇒ silently overwrote** the existing project. |
| Reload/recovery | Projects tab lists records via `listProjects()` = `store.getAll()` — **loads every full record incl. all audio**; `openProject(record)` restores. |

## 2. Data model (what already existed — nothing invented)
Record fields: `id, name, updatedAt, bpm, lyrics{lines,key,chordsText}, audio[], tracks[{meta,audioRef}], buses, lanes, loop, midi{clips,drumPattern,sampler}, favorite`. **Missing and added (all optional, safe defaults):** `createdAt`, `savedBy: 'auto'|'manual'`, `summary{peaks,durationSec}`. Not present and **not invented**: key detection result, cover art, status labels, "recoverable" flags.

## 3. Findings
| # | Finding | Action |
|---|---|---|
| H1 | `listProjects()` loads all audio of all projects → unusable at scale (measured on the final build: 100 projects / 50 MB audio = **74 ms vs 5 ms**; 300 projects = 84 ms vs 11 ms) | New derived `projectMeta` store (DB v3), written in the same transaction as the project; backfilled in the upgrade transaction; self-repairing |
| H2 | Autosave bumped `updatedAt` every 20 s even if nothing changed → "Edited 12 min ago" would be a lie; also churned IndexedDB and wrote 20 identical snapshots | Change-aware autosave via a cheap state signature (never encodes audio); snapshots only when changed |
| H3 | Deleting/renaming the *open* project would be undone by autosave | Rename goes through live state; delete resets the workspace; verified in browser (23 s wait) |
| H4 | `openProject()` clears the mixer and sets the id before it can fail → a failure + autosave could overwrite the stored project | `projectState.loading` guard; failure resets to a fresh unsaved workspace; verified the corrupt record is byte-identical after autosave |
| H5 | `.rtzip` import silently overwrote an existing project with the same id | Import now adds to the library (never opens it) and imports as "… copy" on id collision |
| H6 | `deleteProject` used two transactions → partial failure could leave orphan versions | One transaction over projects + meta + versions |
| H7 | **Lyrics editor fields were not populated on open or cleared on new project** (Edit showed empty/stale text; "Reading mode" would overwrite the project's lyrics) — pre-existing, surfaced by templates | Fixed (3 lines, `openProject` + `resetWorkspace`) |
| H8 | Lyrics-only / MIDI-before-audio projects were never autosaved (guard required tracks/MIDI + mixer) | Guard now = persisted OR has content (tracks, MIDI, lyrics); works without the audio engine |
| H9 | Version history panel sat at the page bottom behind the fixed transport bar (unclickable) | Converted to a native modal `<dialog>` |
| H10 | `.lg` buttons (40 px) overrode the 44 px touch minimum (Phase 1 primitive bug) | Fixed in `primitives.css` |
| H11 | Inline chord placements (`lyricsDoc.lineChords`) are **not saved** with projects | **Not fixed** (Lyrics phase) — recorded |

## 4. Design decisions
- **Home = first tab and landing screen**; the old *Projects* tab became **Project** (current-project name, save, autosave status, backup/restore, shortcuts). Recent-projects list, New, Import and History moved to Home — nothing removed.
- **Primary flow:** New Project (one click, blank) → template row → create → persisted immediately (appears on Home even while empty) → lands in the existing workspace tab. No second DAW shell.
- **Templates only set existing state** (BPM, landing tab, MIDI instrument of the first clip): Blank · Songwriting (Lyrics, 84 BPM) · Beat (MIDI Studio, bass, 92) · Keys & Melody (piano roll, synth, 100). Podcast/spoken-word, genre kits, pre-made tracks were **not offered**: they would need new functionality.
- **Recovery:** autosave writes into the project itself, so there is no separate "recovered" data to show. Instead the truthful signal is exposed: `Edited 4 min ago · Autosaved` (from `savedBy`). No fake recovery banner.
- **Visual identity:** real waveform peaks (48 bins, computed from live buffers with bounded sparse sampling + per-buffer cache; MIDI-only projects use note density), else a deterministic bar shape from the project id; one `<path>` per visual; colour from the theme-aware `--track-N` palette.
- **Landing tab when opening:** empty → Record; has tracks → Mixer; MIDI-only → MIDI; lyrics-only → Lyrics.
- **Opening never touches the microphone** (verified: `getUserMedia` count 0 across launch, create, open, import, 300 projects).

## 5. What was deliberately NOT done
Full workspace/timeline/mixer redesign, command palette, cloud/accounts, shared asset store (duplicate/snapshot still copy audio — documented), project status labels, thumbnails beyond the waveform, drag-and-drop import, multi-select, folders/tags, "restore snapshot" shortcut on cards (entry point = ⋯ → Version history, which reuses the existing history list).

## 6. Known limits
- The grid renders every project (300 projects ≈ 2.8k DOM nodes, search/sort re-render 29–40 ms). Beyond ~500 projects it should be virtualised/paged.
- Visuals for imported or migrated projects use the deterministic fallback until the project is opened and saved once (peaks/duration are computed from live audio).
- Duplicate and version snapshots still copy audio (no shared asset store).
- Production build, Firefox/Safari and real devices were not tested.
