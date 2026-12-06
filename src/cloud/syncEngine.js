import { enqueueSyncJob, listSyncJobs, removeSyncJob, updateSyncJob, getSyncMetadata, setSyncMetadata } from '../storage/cloudSyncStore.js';

export class SyncConflictError extends Error {
  constructor(message, details = {}) { super(message); this.name = 'SyncConflictError'; this.code = 'SYNC_CONFLICT'; this.details = details; }
}

export class CloudSyncError extends Error {
  constructor(message, { code = 'SYNC_ERROR', retryable = false, cause } = {}) {
    super(message, cause ? { cause } : undefined); this.name = 'CloudSyncError'; this.code = code; this.retryable = retryable;
  }
}

const checksumOf = (snapshot) => String(snapshot?.checksum || '');
const validSnapshot = (snapshot) => snapshot && typeof snapshot.projectId === 'string' && snapshot.projectId &&
  typeof snapshot.checksum === 'string' && snapshot.checksum && snapshot.payload != null;

/**
 * Provider-neutral sync coordinator. Adapter contract:
 *   getProject(projectId) -> null | { revision, checksum, updatedAt, payload }
 *   putProject({ projectId, baseRevision, checksum, updatedAt, payload }) -> { revision, checksum, updatedAt }
 *
 * The adapter must implement putProject as an atomic compare-and-swap on baseRevision. A 409/412
 * response is a conflict, never an instruction to overwrite. Payloads are opaque (normally .rtzip).
 * Local persistence remains authoritative and is never called from this module.
 */
export class CloudSyncEngine {
  constructor({ adapter = null, getLocalSnapshot, applyRemoteSnapshot, queue = {}, now = () => Date.now() } = {}) {
    this.adapter = adapter;
    this.getLocalSnapshot = getLocalSnapshot;
    this.applyRemoteSnapshot = applyRemoteSnapshot;
    this.queue = { enqueue: enqueueSyncJob, list: listSyncJobs, remove: removeSyncJob, update: updateSyncJob, ...queue };
    this.now = now;
    this.listeners = new Set();
    this.running = new Set();
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(event) { for (const listener of this.listeners) { try { listener(event); } catch (_) { /* observer isolation */ } } }

  assertReady() {
    if (!this.adapter) throw new CloudSyncError('Cloud sync is not configured. Local projects continue to work normally.', { code: 'NOT_CONFIGURED' });
    if (typeof this.getLocalSnapshot !== 'function') throw new CloudSyncError('A local project snapshot provider is required.', { code: 'LOCAL_PROVIDER_MISSING' });
  }

  async queueProject(projectId, direction = 'push') {
    const job = await this.queue.enqueue({ projectId, direction, requestedAt: this.now() });
    this.emit({ type: 'queued', projectId, direction });
    return job;
  }

  async status(projectId) {
    const [jobs, metadata] = await Promise.all([this.queue.list(), getSyncMetadata(projectId)]);
    const job = jobs.find((item) => item.projectId === projectId);
    return { state: this.running.has(projectId) ? 'syncing' : job ? (job.lastError ? 'error' : 'queued') : metadata ? 'synced' : 'not-synced',
      queued: !!job, direction: job?.direction || null, lastSyncedAt: metadata?.syncedAt || null,
      remoteRevision: metadata?.remoteRevision || null, lastError: job?.lastError || null };
  }

  async syncProject(projectId, { direction = 'push' } = {}) {
    this.assertReady();
    if (this.running.has(projectId)) return { state: 'already-running', projectId };
    this.running.add(projectId); this.emit({ type: 'sync-start', projectId, direction });
    try {
      const result = direction === 'pull' ? await this.pull(projectId) : await this.push(projectId);
      this.emit({ type: 'sync-complete', projectId, result });
      return result;
    } catch (error) {
      if (error?.retryable || error?.code === 'NETWORK' || error?.name === 'TypeError') {
        await this.queue.enqueue({ projectId, direction, requestedAt: this.now() });
        this.emit({ type: 'queued', projectId, direction, reason: 'offline' });
      }
      this.emit({ type: 'sync-error', projectId, error });
      throw error;
    } finally { this.running.delete(projectId); }
  }

  async push(projectId) {
    const local = await this.getLocalSnapshot(projectId);
    if (!validSnapshot(local) || local.projectId !== projectId) throw new CloudSyncError('The local project snapshot is incomplete.', { code: 'INVALID_LOCAL_SNAPSHOT' });
    const [remote, previous] = await Promise.all([this.adapter.getProject(projectId), getSyncMetadata(projectId)]);
    if (remote && checksumOf(remote) !== checksumOf(local) && !previous) {
      throw new SyncConflictError('A cloud project with this id already exists and has not been linked to this device. Download it or resolve the copies before uploading.',
        { projectId, localChecksum: local.checksum, remoteChecksum: remote.checksum, remoteRevision: remote.revision });
    }
    if (remote && checksumOf(remote) === checksumOf(local)) {
      await setSyncMetadata(projectId, { remoteRevision: remote.revision, checksum: local.checksum, localUpdatedAt: local.updatedAt });
      return { state: 'unchanged', projectId, revision: remote.revision, transferred: false };
    }
    if (remote && previous && previous.remoteRevision !== remote.revision && remote.checksum !== checksumOf(local)) {
      throw new SyncConflictError('This project changed both locally and in cloud storage. Choose which copy to keep before syncing.',
        { projectId, localChecksum: local.checksum, remoteChecksum: remote.checksum, baseRevision: previous.remoteRevision, remoteRevision: remote.revision });
    }
    const baseRevision = previous?.remoteRevision ?? remote?.revision ?? null;
    let saved;
    try {
      saved = await this.adapter.putProject({ projectId, baseRevision, checksum: local.checksum,
        updatedAt: local.updatedAt || this.now(), payload: local.payload });
    } catch (error) {
      if (error?.status === 409 || error?.status === 412 || error?.code === 'SYNC_CONFLICT') {
        throw new SyncConflictError('The cloud copy changed before this upload could finish. No copy was overwritten.', { projectId, cause: error });
      }
      throw error;
    }
    if (!saved || saved.revision == null) throw new CloudSyncError('The cloud provider did not return a revision after upload.', { code: 'INVALID_REMOTE_RESPONSE' });
    await setSyncMetadata(projectId, { remoteRevision: saved.revision, checksum: local.checksum, localUpdatedAt: local.updatedAt || null });
    return { state: 'uploaded', projectId, revision: saved.revision, transferred: true };
  }

  async pull(projectId) {
    if (typeof this.applyRemoteSnapshot !== 'function') throw new CloudSyncError('A remote project importer is required for downloads.', { code: 'REMOTE_APPLIER_MISSING' });
    const remote = await this.adapter.getProject(projectId);
    if (!remote) return { state: 'not-found', projectId };
    const [local, previous] = await Promise.all([this.getLocalSnapshot(projectId), getSyncMetadata(projectId)]);
    if (local && !previous && local.checksum !== remote.checksum) {
      throw new SyncConflictError('A local project with this id is not linked to this cloud copy. The local project was left untouched.',
        { projectId, localChecksum: local.checksum, remoteChecksum: remote.checksum, remoteRevision: remote.revision });
    }
    if (local && previous && local.checksum !== previous.checksum) {
      throw new SyncConflictError(remote.checksum !== previous.checksum
        ? 'Both local and cloud copies changed since the last sync. The local project was left untouched.'
        : 'The local copy has unsynced changes. Download was stopped to protect them.',
      { projectId, localChecksum: local.checksum, remoteChecksum: remote.checksum, remoteRevision: remote.revision });
    }
    if (local && local.checksum === remote.checksum) {
      await setSyncMetadata(projectId, { remoteRevision: remote.revision, checksum: remote.checksum, localUpdatedAt: local.updatedAt });
      return { state: 'unchanged', projectId, revision: remote.revision, transferred: false };
    }
    await this.applyRemoteSnapshot(projectId, remote.payload, { remoteRevision: remote.revision, checksum: remote.checksum });
    await setSyncMetadata(projectId, { remoteRevision: remote.revision, checksum: remote.checksum, localUpdatedAt: this.now() });
    return { state: 'downloaded', projectId, revision: remote.revision, transferred: true };
  }

  attachOnlineListener(target = globalThis) {
    if (!target || typeof target.addEventListener !== 'function') return () => {};
    const resume = () => { if (target.navigator?.onLine === false) return; this.processQueue().catch((error) => this.emit({ type: 'queue-error', error })); };
    target.addEventListener('online', resume);
    return () => target.removeEventListener('online', resume);
  }

  async processQueue({ onProgress } = {}) {
    this.assertReady();
    const jobs = await this.queue.list(); const results = [];
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      try {
        const result = await this.syncProject(job.projectId, { direction: job.direction });
        await this.queue.remove(job.id); results.push({ ...result, jobId: job.id });
      } catch (error) {
        const attempts = (job.attempts || 0) + 1;
        await this.queue.update(job.id, { attempts, lastError: String(error?.message || error), lastAttemptAt: this.now() });
        results.push({ state: error instanceof SyncConflictError ? 'conflict' : 'failed', projectId: job.projectId, error, attempts });
        if (error instanceof SyncConflictError) this.emit({ type: 'conflict', projectId: job.projectId, error });
      }
      if (onProgress) { try { onProgress({ done: i + 1, total: jobs.length, projectId: job.projectId }); } catch (_) { /* observer isolation */ } }
    }
    return results;
  }
}

/** Minimal REST adapter for a future/self-hosted provider; no vendor or account is assumed. */
export class HttpCloudSyncAdapter {
  constructor({ endpoint, fetchImpl = globalThis.fetch, headers = {} } = {}) {
    if (typeof endpoint !== 'string' || !/^https:\/\//i.test(endpoint)) throw new TypeError('Cloud sync endpoint must be an HTTPS URL.');
    if (typeof fetchImpl !== 'function') throw new TypeError('Fetch is unavailable.');
    this.endpoint = endpoint.replace(/\/$/, ''); this.fetch = fetchImpl; this.headers = { ...headers };
  }
  async request(path, options = {}) {
    let response;
    try { response = await this.fetch(`${this.endpoint}${path}`, { ...options, headers: { ...this.headers, ...(options.headers || {}) } }); }
    catch (cause) { throw new CloudSyncError('Cloud service is unreachable. The queued sync can be retried when online.', { code: 'NETWORK', retryable: true, cause }); }
    if (response.status === 404) return null;
    if (response.status === 409 || response.status === 412) throw Object.assign(new Error('Cloud revision conflict.'), { status: response.status });
    if (!response.ok) throw new CloudSyncError(`Cloud service returned HTTP ${response.status}.`, { code: 'HTTP_ERROR', retryable: response.status >= 500 || response.status === 429 });
    return response;
  }
  async getProject(projectId) {
    const response = await this.request(`/projects/${encodeURIComponent(projectId)}`);
    if (!response) return null;
    const meta = await response.json();
    if (!meta || typeof meta.revision !== 'string' || typeof meta.checksum !== 'string') throw new CloudSyncError('Cloud metadata response is invalid.', { code: 'INVALID_REMOTE_RESPONSE' });
    const payloadResponse = await this.request(`/projects/${encodeURIComponent(projectId)}/content`, { headers: { 'If-Match': meta.revision } });
    if (!payloadResponse) throw new CloudSyncError('Cloud project content disappeared during download.', { code: 'REMOTE_CONTENT_MISSING' });
    return { ...meta, payload: await payloadResponse.blob() };
  }
  async putProject({ projectId, baseRevision, checksum, updatedAt, payload }) {
    const headers = { 'Content-Type': payload?.type || 'application/octet-stream', 'X-ReelTape-Checksum': checksum,
      'X-ReelTape-Updated-At': String(updatedAt), ...(baseRevision ? { 'If-Match': baseRevision } : { 'If-None-Match': '*' }) };
    const response = await this.request(`/projects/${encodeURIComponent(projectId)}`, { method: 'PUT', headers, body: payload });
    const meta = await response.json();
    if (!meta || typeof meta.revision !== 'string') throw new CloudSyncError('Cloud upload response is invalid.', { code: 'INVALID_REMOTE_RESPONSE' });
    return meta;
  }
}
