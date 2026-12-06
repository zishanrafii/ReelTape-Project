import { runTx, req, STORE_ACCOUNT, STORE_WORKSPACES, STORE_DEVICES, STORE_PROJECT_ACCESS } from '../storage/idb.js';

const cleanText = (value, label, max = 120) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError(`${label} must be a non-empty string of at most ${max} characters.`);
  return value.trim();
};
const now = () => Date.now();

/** Provider contract: signIn(), getSession(), refreshSession(), signOut(). Tokens remain in provider memory. */
export class AccountService {
  constructor({ provider = null, clock = now } = {}) { this.provider = provider; this.clock = clock; }
  isConfigured() { return !!this.provider && ['signIn', 'getSession', 'signOut'].every((k) => typeof this.provider[k] === 'function'); }
  async signIn(credentials) { if (!this.isConfigured()) throw new Error('No authentication provider is configured. Local projects remain available.'); const session = await this.provider.signIn(credentials); return this._validateSession(session); }
  async session() { if (!this.isConfigured()) return { state: 'local-only', account: null }; const session = await this.provider.getSession(); return session ? this._validateSession(session) : { state: 'signed-out', account: null }; }
  async refresh() { if (!this.isConfigured() || typeof this.provider.refreshSession !== 'function') throw new Error('Session refresh is not supported by the configured provider.'); return this._validateSession(await this.provider.refreshSession()); }
  async signOut() { if (!this.isConfigured()) return { state: 'local-only' }; await this.provider.signOut(); return { state: 'signed-out' }; }
  _validateSession(session) { if (!session || typeof session.userId !== 'string' || !session.userId.trim()) throw new Error('Authentication provider returned an invalid session.'); return { state: 'authenticated', account: { id: session.userId, email: typeof session.email === 'string' ? session.email : null, displayName: typeof session.displayName === 'string' ? session.displayName : null }, expiresAt: Number.isFinite(session.expiresAt) ? session.expiresAt : null }; }
}

export class WorkspaceService {
  constructor({ clock = now, id = () => globalThis.crypto?.randomUUID?.() || `ws-${Math.random().toString(36).slice(2)}` } = {}) { this.clock = clock; this.makeId = id; }
  async create({ name, ownerId = null, kind = 'personal' } = {}) {
    const row = { id: this.makeId(), name: cleanText(name, 'Workspace name'), ownerId: ownerId ? cleanText(ownerId, 'Owner id') : null, kind: kind === 'team' ? 'team' : 'personal', createdAt: this.clock(), updatedAt: this.clock(), role: 'owner' };
    await runTx([STORE_WORKSPACES], 'readwrite', (tx) => req(tx.objectStore(STORE_WORKSPACES).put(row)));
    return row;
  }
  async list(ownerId = undefined) { return runTx([STORE_WORKSPACES], 'readonly', async (tx) => { const store = tx.objectStore(STORE_WORKSPACES); const rows = ownerId === undefined ? await req(store.getAll()) : await req(store.index('byOwner').getAll(ownerId)); return rows.sort((a,b) => a.createdAt - b.createdAt); }); }
  async setActive(workspaceId) { const ws = await runTx([STORE_WORKSPACES], 'readonly', (tx) => req(tx.objectStore(STORE_WORKSPACES).get(workspaceId))); if (!ws) throw new Error('Workspace was not found.'); await runTx([STORE_ACCOUNT], 'readwrite', (tx) => req(tx.objectStore(STORE_ACCOUNT).put({ id: 'settings', activeWorkspaceId: workspaceId, updatedAt: this.clock() }))); return ws; }
  async active() { const settings = await runTx([STORE_ACCOUNT], 'readonly', (tx) => req(tx.objectStore(STORE_ACCOUNT).get('settings'))); if (!settings?.activeWorkspaceId) return null; return runTx([STORE_WORKSPACES], 'readonly', (tx) => req(tx.objectStore(STORE_WORKSPACES).get(settings.activeWorkspaceId))); }
  async projectLibrary(workspaceId) { return runTx([STORE_PROJECT_ACCESS], 'readonly', (tx) => req(tx.objectStore(STORE_PROJECT_ACCESS).index('byWorkspace').getAll(workspaceId))); }
  async linkProject({ projectId, workspaceId, role = 'owner', cloudProjectId = null }) { cleanText(projectId, 'Project id'); cleanText(workspaceId, 'Workspace id'); if (!['owner','editor','viewer'].includes(role)) throw new TypeError('Invalid project role.'); const row = { projectId, workspaceId, role, cloudProjectId, linkedAt: this.clock() }; await runTx([STORE_PROJECT_ACCESS], 'readwrite', (tx) => req(tx.objectStore(STORE_PROJECT_ACCESS).put(row))); return row; }
  async permission(projectId, action) { const row = await runTx([STORE_PROJECT_ACCESS], 'readonly', (tx) => req(tx.objectStore(STORE_PROJECT_ACCESS).get(projectId))); const allowed = action === 'view' ? ['owner','editor','viewer'] : action === 'edit' ? ['owner','editor'] : action === 'manage' ? ['owner'] : []; return { allowed: !!row && allowed.includes(row.role), role: row?.role || null, source: 'local-metadata-only' }; }
}

export async function getCloudStorageQuota({ storage = globalThis.navigator?.storage, configuredQuotaBytes = null } = {}) {
  let estimate = null;
  if (storage && typeof storage.estimate === 'function') { try { estimate = await storage.estimate(); } catch (_) { estimate = null; } }
  const usage = Number.isFinite(estimate?.usage) ? estimate.usage : null;
  const browserQuota = Number.isFinite(estimate?.quota) ? estimate.quota : null;
  const quota = Number.isFinite(configuredQuotaBytes) && configuredQuotaBytes >= 0 ? configuredQuotaBytes : browserQuota;
  return { usageBytes: usage, quotaBytes: quota, availableBytes: usage != null && quota != null ? Math.max(0, quota - usage) : null, source: configuredQuotaBytes != null ? 'provider-plan' : browserQuota != null ? 'browser-estimate' : 'unavailable', isEstimate: configuredQuotaBytes == null };
}

export class DeviceService {
  constructor({ clock = now, id = () => globalThis.crypto?.randomUUID?.() || `device-${Math.random().toString(36).slice(2)}` } = {}) { this.clock = clock; this.makeId = id; }
  async register({ accountId = null, label = 'This device', userAgent = globalThis.navigator?.userAgent || '' } = {}) { const row = { id: this.makeId(), accountId, label: cleanText(label, 'Device label', 80), userAgent: String(userAgent).slice(0, 300), createdAt: this.clock(), lastSeenAt: this.clock(), revokedAt: null }; await runTx([STORE_DEVICES], 'readwrite', (tx) => req(tx.objectStore(STORE_DEVICES).put(row))); return row; }
  async list(accountId = undefined) { return runTx([STORE_DEVICES], 'readonly', async (tx) => { const store = tx.objectStore(STORE_DEVICES); return accountId === undefined ? req(store.getAll()) : req(store.index('byAccount').getAll(accountId)); }); }
  async revoke(deviceId) { return runTx([STORE_DEVICES], 'readwrite', async (tx) => { const store = tx.objectStore(STORE_DEVICES); const row = await req(store.get(deviceId)); if (!row) return false; await req(store.put({ ...row, revokedAt: this.clock() })); return true; }); }
}
