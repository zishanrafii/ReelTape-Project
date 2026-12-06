// Phase 3 / Prompt 02, Task 6: version restore safety. Real orchestrator, in-memory collaborators that
// log every operation, so ordering ("snapshot BEFORE any change") and "nothing changed on failure" are asserted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restoreVersionSafely, stripSnapshotFields } from '../src/storage/versionRestore.js';
import { validateProjectRecord } from '../src/storage/projectSummary.js';

const GOOD = () => ({ id: 'p1', projectId: 'p1', versionId: 'p1__9', snapshotAt: 9, name: 'Old mix', tracks: [], audio: [], lyrics: { lines: [{ text: 'a' }] } });

// A fake app: `live` is the open project; every collaborator logs to `log`.
function harness(over = {}) {
  const log = []; const live = { name: 'Current work', version: 'live' }; const storedVersions = []; let persisted = null;
  const deps = {
    projectId: 'p1', versionId: 'p1__9',
    loadVersion: async () => { log.push('load'); return GOOD(); },
    validate: (r) => { log.push('validate'); return validateProjectRecord(r); },
    prepare: async (p) => { log.push('prepare'); return { project: p }; },
    snapshotCurrent: async () => { log.push('snapshot'); storedVersions.push({ ...live }); },
    commit: (prep) => { log.push('commit'); live.name = prep.project.name; live.version = 'restored'; },
    persist: async (p) => { log.push('persist'); persisted = p.name; },
    ...over
  };
  return { deps, log, live, storedVersions, persisted: () => persisted };
}
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };

test('success: current state is snapshotted BEFORE it is replaced, then restored and saved', async () => {
  const h = harness();
  const r = await restoreVersionSafely(h.deps);
  assert.equal(r.ok, true); assert.equal(r.persisted, true);
  assert.deepEqual(h.log, ['load', 'validate', 'prepare', 'snapshot', 'commit', 'persist'], 'snapshot precedes commit');
  assert.deepEqual(h.storedVersions, [{ name: 'Current work', version: 'live' }], 'the pre-restore state was captured, so the restore can be undone');
  assert.equal(h.live.name, 'Old mix'); assert.equal(h.persisted(), 'Old mix');
  assert.equal(r.project.versionId, undefined, 'snapshot bookkeeping stripped');
});

test('load failure (storage error): nothing changes, clear message, no throw', async () => {
  const h = harness({ loadVersion: async () => { throw new Error('IDB down'); } });
  const r = await quiet(() => restoreVersionSafely(h.deps));
  assert.equal(r.ok, false); assert.equal(r.stage, 'load'); assert.equal(r.preserved, true);
  assert.match(r.message, /current project was not changed/i);
  assert.deepEqual(h.log, []); assert.equal(h.live.version, 'live'); assert.equal(h.storedVersions.length, 0);
});

test('version no longer exists: nothing changes', async () => {
  const h = harness({ loadVersion: async () => null });
  const r = await restoreVersionSafely(h.deps);
  assert.equal(r.stage, 'missing'); assert.match(r.message, /no longer available/);
  assert.equal(h.live.version, 'live'); assert.ok(!h.log.includes('snapshot'));
});

test('invalid / damaged version is rejected BEFORE anything is touched', async () => {
  for (const bad of [{ id: 'p1', projectId: 'p1', tracks: 'not-an-array' }, { projectId: 'p1' }, 'junk', { id: 'p1', projectId: 'p1', audio: {} }]) {
    const h = harness({ loadVersion: async () => bad });
    const r = await restoreVersionSafely(h.deps);
    assert.equal(r.ok, false, JSON.stringify(bad)); assert.equal(r.stage, 'invalid'); assert.equal(r.preserved, true);
    assert.match(r.message, /can't be restored/); assert.match(r.message, /not changed/);
    assert.equal(h.live.version, 'live'); assert.ok(!h.log.includes('snapshot') && !h.log.includes('commit'));
  }
});

test('a version that belongs to a different project is refused', async () => {
  const h = harness({ loadVersion: async () => ({ ...GOOD(), id: 'other', projectId: 'other' }) });
  const r = await restoreVersionSafely(h.deps);
  assert.equal(r.stage, 'invalid'); assert.match(r.message, /different project/);
  assert.equal(h.live.version, 'live');
});

test('prepare failure (e.g. audio cannot be decoded): current project preserved, no snapshot clutter, no commit', async () => {
  const h = harness({ prepare: async () => { throw new Error('1 track could not be decoded'); } });
  const r = await quiet(() => restoreVersionSafely(h.deps));
  assert.equal(r.ok, false); assert.equal(r.stage, 'prepare'); assert.equal(r.preserved, true);
  assert.match(r.message, /1 track could not be decoded/);
  assert.equal(h.live.version, 'live');
  assert.ok(!h.log.includes('snapshot') && !h.log.includes('commit') && !h.log.includes('persist'));
});

test('snapshot failure (e.g. out of space): restore is ABORTED rather than done without a safety net', async () => {
  const h = harness({ snapshotCurrent: async () => { throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); } });
  const r = await quiet(() => restoreVersionSafely(h.deps));
  assert.equal(r.ok, false); assert.equal(r.stage, 'snapshot'); assert.equal(r.preserved, true);
  assert.match(r.message, /nothing was restored/i);
  assert.equal(h.live.version, 'live'); assert.ok(!h.log.includes('commit'));
});

test('commit failure: reported as undone/preserved; stored project is not overwritten', async () => {
  const h = harness({ commit: () => { throw new Error('render failed'); } });
  const r = await quiet(() => restoreVersionSafely(h.deps));
  assert.equal(r.ok, false); assert.equal(r.stage, 'commit'); assert.equal(r.preserved, true);
  assert.match(r.message, /undone/);
  assert.ok(!h.log.includes('persist'), 'the stored project is never overwritten by a failed restore');
  assert.equal(h.storedVersions.length, 1, 'the safety snapshot exists, so even then nothing is lost');
});

test('persist failure after a good restore: restore stays live, user is warned it is not saved yet', async () => {
  const h = harness({ persist: async () => { throw new Error('disk full'); } });
  const r = await quiet(() => restoreVersionSafely(h.deps));
  assert.equal(r.ok, true); assert.equal(r.persisted, false);
  assert.match(r.message, /couldn't be saved yet/); assert.equal(h.live.name, 'Old mix');
});

test('the orchestrator never throws, even if collaborators throw synchronously or return junk', async () => {
  const h = harness({ validate: () => { throw new Error('validator bug'); } });
  const r = await restoreVersionSafely(h.deps);
  assert.equal(r.ok, false); assert.equal(r.stage, 'invalid');
  const h2 = harness({ validate: () => undefined });
  assert.equal((await restoreVersionSafely(h2.deps)).ok, false);
});

test('stripSnapshotFields removes only snapshot bookkeeping and does not mutate the stored record', () => {
  const rec = GOOD(); const out = stripSnapshotFields(rec);
  assert.deepEqual(Object.keys(out).sort(), ['audio', 'id', 'lyrics', 'name', 'tracks']);
  assert.equal(rec.versionId, 'p1__9');
});
