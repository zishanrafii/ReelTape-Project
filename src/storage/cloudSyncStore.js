import { runTx, req, STORE_SYNC_QUEUE, STORE_SYNC_META } from './idb.js';

export async function enqueueSyncJob(job) {
  if (!job || typeof job.projectId !== 'string' || !job.projectId.trim()) throw new TypeError('A project id is required for a sync job.');
  const row = {
    id: job.id || `${job.projectId}:${job.direction || 'push'}`,
    projectId: job.projectId,
    direction: job.direction === 'pull' ? 'pull' : 'push',
    requestedAt: Number.isFinite(job.requestedAt) ? job.requestedAt : Date.now(),
    attempts: Number.isInteger(job.attempts) ? job.attempts : 0,
    lastError: null
  };
  return runTx([STORE_SYNC_QUEUE], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_SYNC_QUEUE);
    const old = await req(store.get(row.id));
    await req(store.put({ ...old, ...row, createdAt: old?.createdAt || Date.now() }));
    return row;
  });
}

export async function listSyncJobs() {
  return runTx([STORE_SYNC_QUEUE], 'readonly', (tx) => req(tx.objectStore(STORE_SYNC_QUEUE).getAll()));
}

export async function removeSyncJob(id) {
  return runTx([STORE_SYNC_QUEUE], 'readwrite', async (tx) => { await req(tx.objectStore(STORE_SYNC_QUEUE).delete(id)); return true; });
}

export async function updateSyncJob(id, patch) {
  return runTx([STORE_SYNC_QUEUE], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_SYNC_QUEUE); const row = await req(store.get(id));
    if (!row) return null;
    const next = { ...row, ...patch, id: row.id, projectId: row.projectId };
    await req(store.put(next)); return next;
  });
}

export async function getSyncMetadata(projectId) {
  return runTx([STORE_SYNC_META], 'readonly', (tx) => req(tx.objectStore(STORE_SYNC_META).get(projectId)));
}

export async function setSyncMetadata(projectId, metadata) {
  if (typeof projectId !== 'string' || !projectId) throw new TypeError('A project id is required.');
  const row = { ...metadata, projectId, syncedAt: Date.now() };
  return runTx([STORE_SYNC_META], 'readwrite', async (tx) => { await req(tx.objectStore(STORE_SYNC_META).put(row)); return row; });
}
