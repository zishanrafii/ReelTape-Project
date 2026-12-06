// Safe version restore (Phase 3 / Prompt 02, Task 6).
//
// Order matters; every step before `commit` leaves the open project completely untouched:
//   1. load      read the stored version
//   2. validate  structure + it must belong to this project
//   3. prepare   decode/build the restored project OFF TO THE SIDE (can fail; nothing live changed)
//   4. snapshot  save the CURRENT project as a version, so the restore itself can be undone
//   5. commit    swap the prepared state in (synchronous; the app rolls itself back if it throws)
//   6. persist   write the restored project as the stored project
//
// Any failure before `commit` => nothing changed ("preserved: true"). A commit failure is rolled back
// by the app's commit function, so it is also preserved. A persist failure after a successful commit
// is reported as a warning (the restore is live in memory, but is not yet saved).
//
// All collaborators are injected, so the real app passes IndexedDB/DOM-backed functions and tests
// pass in-memory ones. The function never throws.

const SNAPSHOT_FIELDS = ['versionId', 'projectId', 'snapshotAt'];

// Snapshot bookkeeping is not part of a project; return a copy without it.
export function stripSnapshotFields(record) {
  const copy = { ...record };
  SNAPSHOT_FIELDS.forEach((k) => { delete copy[k]; });
  return copy;
}

export async function restoreVersionSafely({ projectId, versionId, loadVersion, validate, prepare, snapshotCurrent, commit, persist }) {
  const fail = (stage, message, error, extra = {}) => {
    if (error) console.error(`[ReelTape] version restore failed at "${stage}":`, error);
    return { ok: false, stage, message, error: error || null, preserved: true, ...extra };
  };

  let record;
  try { record = await loadVersion(versionId); } catch (e) {
    return fail('load', "Couldn't read that version from storage. Your current project was not changed.", e);
  }
  if (!record) return fail('missing', 'That version is no longer available. Your current project was not changed.');

  let verdict;
  try { verdict = validate(record); } catch (e) { verdict = { ok: false, reason: 'it could not be checked' }; }
  if (!verdict || !verdict.ok) {
    return fail('invalid', `That version can't be restored because ${verdict && verdict.reason ? verdict.reason.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase()) : 'its data is damaged'}. Your current project was not changed.`);
  }
  if (record.projectId !== projectId && record.id !== projectId) {
    return fail('invalid', 'That version belongs to a different project and was not restored. Your current project was not changed.');
  }

  const project = stripSnapshotFields(record);

  let prepared;
  try { prepared = await prepare(project); } catch (e) {
    return fail('prepare', `That version can't be restored: ${e && e.message ? e.message : 'it could not be loaded'}. Your current project was not changed.`, e);
  }

  try { await snapshotCurrent(); } catch (e) {
    return fail('snapshot', "Couldn't back up your current project first, so nothing was restored or changed. Free up storage space and try again.", e);
  }

  try { commit(prepared); } catch (e) {
    return fail('commit', 'Restoring failed part-way and was undone. Your current project is exactly as it was.', e);
  }

  try { await persist(project); } catch (e) {
    console.error('[ReelTape] restored version could not be saved:', e);
    return {
      ok: true, persisted: false, error: e, project,
      message: "Version restored, but it couldn't be saved yet — keep the project open and use Save (or export a .rtzip) once storage is available."
    };
  }
  return { ok: true, persisted: true, project, message: 'Version restored. Your previous state was saved as a version, so you can switch back.' };
}
