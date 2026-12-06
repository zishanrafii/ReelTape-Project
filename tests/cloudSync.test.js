import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore } from './helpers/storageEnv.js';
import { CloudSyncEngine, CloudSyncError, SyncConflictError, HttpCloudSyncAdapter } from '../src/cloud/syncEngine.js';
import { listSyncJobs } from '../src/storage/cloudSyncStore.js';

let factory;
beforeEach(() => { factory = freshStore(); });

function setup({ local = { projectId: 'song-1', checksum: 'local-a', updatedAt: 10, payload: new Blob(['archive-a']) }, remote = null } = {}) {
  let current = local;
  let remoteRow = remote;
  let writes = 0;
  const adapter = {
    async getProject() { return remoteRow; },
    async putProject(input) {
      if ((remoteRow?.revision || null) !== input.baseRevision) throw Object.assign(new Error('revision changed'), { status: 412 });
      writes++;
      remoteRow = { revision: `r${writes}`, checksum: input.checksum, updatedAt: input.updatedAt, payload: input.payload };
      return { revision: remoteRow.revision, checksum: remoteRow.checksum, updatedAt: remoteRow.updatedAt };
    }
  };
  const applied = [];
  const engine = new CloudSyncEngine({ adapter, getLocalSnapshot: async () => current,
    applyRemoteSnapshot: async (id, payload, meta) => { applied.push({ id, payload, meta }); current = { projectId: id, checksum: meta.checksum, updatedAt: 20, payload }; } });
  return { engine, adapter, applied, getLocal: () => current, setLocal: (v) => { current = v; }, getRemote: () => remoteRow, setRemote: (v) => { remoteRow = v; }, writes: () => writes };
}

test('first push uploads a snapshot and persists the acknowledged remote revision', async () => {
  const x = setup();
  const result = await x.engine.syncProject('song-1');
  assert.equal(result.state, 'uploaded'); assert.equal(result.revision, 'r1'); assert.equal(x.writes(), 1);
  assert.equal((await x.engine.status('song-1')).state, 'synced');
});

test('unchanged local snapshot is skipped without transferring the archive', async () => {
  const x = setup({ remote: { revision: 'r8', checksum: 'local-a', payload: new Blob(['same']) } });
  const result = await x.engine.syncProject('song-1');
  assert.equal(result.state, 'unchanged'); assert.equal(result.transferred, false); assert.equal(x.writes(), 0);
});

test('remote revision drift after a prior sync is reported as a conflict, never overwritten', async () => {
  const x = setup(); await x.engine.syncProject('song-1');
  x.setRemote({ revision: 'remote-new', checksum: 'remote-b', payload: new Blob(['remote']) });
  x.setLocal({ projectId: 'song-1', checksum: 'local-c', updatedAt: 30, payload: new Blob(['local']) });
  await assert.rejects(x.engine.syncProject('song-1'), SyncConflictError);
  assert.equal(x.getRemote().revision, 'remote-new'); assert.equal(x.writes(), 1);
});

test('offline queue survives a failed attempt and drains after connectivity returns', async () => {
  const x = setup();
  await x.engine.queueProject('song-1');
  x.adapter.getProject = async () => { throw new CloudSyncError('offline', { retryable: true }); };
  const failed = await x.engine.processQueue();
  assert.equal(failed[0].state, 'failed'); assert.equal((await listSyncJobs()).length, 1);
  x.adapter.getProject = async () => null;
  const completed = await x.engine.processQueue();
  assert.equal(completed[0].state, 'uploaded'); assert.equal((await listSyncJobs()).length, 0);
});

test('pull downloads remote payload when local project has not diverged', async () => {
  const x = setup({ local: null, remote: { revision: 'r3', checksum: 'remote-a', payload: new Blob(['remote archive']) } });
  const result = await x.engine.syncProject('song-1', { direction: 'pull' });
  assert.equal(result.state, 'downloaded'); assert.equal(x.applied.length, 1);
  assert.equal(await x.applied[0].payload.text(), 'remote archive');
});

test('pull detects divergent local and remote copies and leaves local data untouched', async () => {
  const x = setup({ remote: { revision: 'r1', checksum: 'remote-a', payload: new Blob(['remote']) } });
  // Establish the last common point, then diverge both sides.
  const meta = await import('../src/storage/cloudSyncStore.js');
  await meta.setSyncMetadata('song-1', { remoteRevision: 'r0', checksum: 'common' });
  x.setLocal({ projectId: 'song-1', checksum: 'local-b', updatedAt: 40, payload: new Blob(['local']) });
  await assert.rejects(x.engine.syncProject('song-1', { direction: 'pull' }), SyncConflictError);
  assert.equal(x.applied.length, 0); assert.equal(x.getLocal().checksum, 'local-b');
});

test('queueing does not require a configured cloud adapter and status reports queued', async () => {
  const engine = new CloudSyncEngine();
  await engine.queueProject('local-only');
  assert.equal((await engine.status('local-only')).state, 'queued');
  await assert.rejects(engine.syncProject('local-only'), (e) => e instanceof CloudSyncError && e.code === 'NOT_CONFIGURED');
});

test('HTTP adapter requires HTTPS and uses revision preconditions for writes', async () => {
  assert.throws(() => new HttpCloudSyncAdapter({ endpoint: 'http://example.test' }), /HTTPS/);
  let seen;
  const adapter = new HttpCloudSyncAdapter({ endpoint: 'https://sync.example.test/api', fetchImpl: async (_url, options) => {
    seen = options;
    return { ok: true, status: 200, json: async () => ({ revision: 'r2' }) };
  } });
  await adapter.putProject({ projectId: 'a/b', baseRevision: 'r1', checksum: 'abc', updatedAt: 1, payload: new Blob(['x']) });
  assert.equal(seen.headers['If-Match'], 'r1'); assert.equal(seen.method, 'PUT');
});

test('project snapshot hashes the portable archive with SHA-256 and preserves project identity', async () => {
  const { createProjectSnapshot } = await import('../src/cloud/projectSnapshot.js');
  const snapshot = await createProjectSnapshot({ id: 'hash-song', updatedAt: 12 }, { archiveBuilder: async () => new Blob(['portable project']) });
  assert.equal(snapshot.projectId, 'hash-song'); assert.equal(snapshot.updatedAt, 12);
  assert.match(snapshot.checksum, /^[a-f0-9]{64}$/); assert.equal(await snapshot.payload.text(), 'portable project');
});

test('remote snapshot application rejects a project-id mismatch before saving', async () => {
  const { applyProjectSnapshot } = await import('../src/cloud/projectSnapshot.js');
  let saved = false;
  await assert.rejects(applyProjectSnapshot('expected', new Blob(['archive']), {
    archiveReader: async () => ({ id: 'other' }), save: async () => { saved = true; }
  }), /does not match/);
  assert.equal(saved, false);
});

test('direct offline sync automatically persists a retry job', async () => {
  const x = setup();
  x.adapter.getProject = async () => { throw new CloudSyncError('offline', { retryable: true }); };
  await assert.rejects(x.engine.syncProject('song-1'), CloudSyncError);
  const jobs = await listSyncJobs();
  assert.equal(jobs.length, 1); assert.equal(jobs[0].projectId, 'song-1');
});

test('an unlinked existing cloud project is not silently overwritten', async () => {
  const x = setup({ remote: { revision: 'r4', checksum: 'different-cloud-copy', payload: new Blob(['remote']) } });
  await assert.rejects(x.engine.syncProject('song-1'), SyncConflictError);
  assert.equal(x.writes(), 0); assert.equal(x.getRemote().revision, 'r4');
});

test('push detects a cloud-only revision change even when the local snapshot is unchanged', async () => {
  const x = setup(); await x.engine.syncProject('song-1');
  x.setRemote({ revision: 'remote-only', checksum: 'remote-new', payload: new Blob(['remote']) });
  await assert.rejects(x.engine.syncProject('song-1'), SyncConflictError);
  assert.equal(x.getRemote().revision, 'remote-only'); assert.equal(x.writes(), 1);
});

test('pull refuses to overwrite an unlinked local project with a different cloud copy', async () => {
  const x = setup({ remote: { revision: 'r7', checksum: 'cloud-copy', payload: new Blob(['cloud']) } });
  await assert.rejects(x.engine.syncProject('song-1', { direction: 'pull' }), SyncConflictError);
  assert.equal(x.applied.length, 0); assert.equal(x.getLocal().checksum, 'local-a');
});

test('pull refuses to overwrite local unsynced edits even when the remote copy has not changed', async () => {
  const x = setup(); await x.engine.syncProject('song-1');
  x.setLocal({ projectId: 'song-1', checksum: 'local-new', updatedAt: 50, payload: new Blob(['local newer']) });
  await assert.rejects(x.engine.syncProject('song-1', { direction: 'pull' }), SyncConflictError);
  assert.equal(x.applied.length, 0); assert.equal(x.getLocal().checksum, 'local-new');
});
