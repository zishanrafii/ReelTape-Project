import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, idb } from './helpers/storageEnv.js';
import { AccountService, WorkspaceService, DeviceService, getCloudStorageQuota } from '../src/account/accountService.js';

beforeEach(() => freshStore());

test('account service remains in local-only mode without an auth provider', async () => {
  const account = new AccountService();
  assert.deepEqual(await account.session(), { state: 'local-only', account: null });
  await assert.rejects(() => account.signIn({ email: 'x' }), /No authentication provider/);
  assert.deepEqual(await account.signOut(), { state: 'local-only' });
});

test('account service validates provider sessions and never persists credentials', async () => {
  const provider = { signIn: async () => ({ userId: 'user-1', email: 'a@example.test', accessToken: 'secret' }), getSession: async () => ({ userId: 'user-1' }), signOut: async () => {} };
  const account = new AccountService({ provider });
  assert.deepEqual(await account.signIn({}), { state: 'authenticated', account: { id: 'user-1', email: 'a@example.test', displayName: null }, expiresAt: null });
  const rows = await idb.runTx('account', 'readonly', (tx) => idb.req(tx.objectStore('account').getAll()));
  assert.deepEqual(rows, [], 'tokens are not written to IndexedDB');
  const invalid = new AccountService({ provider: { ...provider, getSession: async () => ({ email: 'missing-id' }) } });
  await assert.rejects(() => invalid.session(), /invalid session/);
});

test('workspace create/list/active selection is persisted and rejects invalid names', async () => {
  let n = 0; const workspaces = new WorkspaceService({ id: () => `ws-${++n}`, clock: () => 100 + n });
  const personal = await workspaces.create({ name: 'Personal', ownerId: 'u1' });
  await workspaces.create({ name: 'Team', ownerId: 'u1', kind: 'team' });
  assert.equal((await workspaces.list('u1')).length, 2);
  assert.equal((await workspaces.setActive(personal.id)).id, personal.id);
  assert.equal((await workspaces.active()).id, personal.id);
  await assert.rejects(() => workspaces.create({ name: '  ' }), /Workspace name/);
});

test('project library links enforce roles and permissions distinguish view/edit/manage', async () => {
  const workspaces = new WorkspaceService({ id: () => 'ws-1' });
  await workspaces.create({ name: 'Studio' });
  await workspaces.linkProject({ projectId: 'p1', workspaceId: 'ws-1', role: 'viewer', cloudProjectId: 'remote-1' });
  assert.equal((await workspaces.projectLibrary('ws-1')).length, 1);
  assert.deepEqual(await workspaces.permission('p1', 'view'), { allowed: true, role: 'viewer', source: 'local-metadata-only' });
  assert.equal((await workspaces.permission('p1', 'edit')).allowed, false);
  assert.equal((await workspaces.permission('p1', 'manage')).allowed, false);
  await assert.rejects(() => workspaces.linkProject({ projectId: 'p2', workspaceId: 'ws-1', role: 'admin' }), /Invalid project role/);
});

test('device registry records and revokes local device metadata without claiming remote logout', async () => {
  let n = 0; const devices = new DeviceService({ id: () => `d-${++n}`, clock: () => 500 });
  const d = await devices.register({ accountId: 'u1', label: 'Android phone', userAgent: 'test-agent' });
  assert.equal((await devices.list('u1')).length, 1);
  assert.equal(await devices.revoke(d.id), true);
  assert.equal((await devices.list('u1'))[0].revokedAt, 500);
  assert.equal(await devices.revoke('missing'), false);
});

test('cloud quota reports browser estimates or configured provider quota without inventing capacity', async () => {
  assert.deepEqual(await getCloudStorageQuota({ storage: { estimate: async () => ({ usage: 40, quota: 100 }) } }), { usageBytes: 40, quotaBytes: 100, availableBytes: 60, source: 'browser-estimate', isEstimate: true });
  assert.deepEqual(await getCloudStorageQuota({ storage: null }), { usageBytes: null, quotaBytes: null, availableBytes: null, source: 'unavailable', isEstimate: true });
  assert.equal((await getCloudStorageQuota({ storage: { estimate: async () => ({ usage: 40, quota: 100 }) }, configuredQuotaBytes: 80 })).availableBytes, 40);
});
