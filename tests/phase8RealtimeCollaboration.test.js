import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeCollaboration, CollaborationError, createWebSocketCollaborationAdapter } from '../src/collaboration/realtimeCollaboration.js';

function harness(role = 'editor', now = () => 1000) {
  const sent = []; let receive; let closed = false;
  const client = new RealtimeCollaboration({ clientId: 'client-a', now, adapterFactory: async ({ onMessage }) => {
    receive = onMessage; return { send: (message) => sent.push(message), close: () => { closed = true; } };
  } });
  return { client, sent, deliver: (message) => receive(message), wasClosed: () => closed, role };
}

test('connect establishes a project-scoped session and sends join metadata', async () => {
  const h = harness(); const result = await h.client.connect({ projectId: 'p1', workspaceId: 'w1', userId: 'u1', role: 'editor' });
  assert.equal(result.state, 'connected'); assert.equal(h.sent[0].type, 'join'); assert.equal(h.sent[0].projectId, 'p1');
});

test('rejects invalid ids, roles and duplicate connections', async () => {
  const h = harness(); await assert.rejects(() => h.client.connect({ projectId: '../p', workspaceId: 'w', userId: 'u' }), CollaborationError);
  await assert.rejects(() => h.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'admin' }), { code: 'INVALID_ROLE' });
  await h.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'editor' });
  await assert.rejects(() => h.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u' }), { code: 'ALREADY_CONNECTED' });
});

test('editors can publish bounded operations; viewers cannot', async () => {
  const editor = harness(); await editor.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'editor' });
  const op = editor.client.publishOperation({ operationId: 'op-1', kind: 'track.rename', payload: { trackId: 't1', name: 'Vocal' } });
  assert.equal(op.type, 'operation'); assert.equal(editor.sent.at(-1).operationId, 'op-1');
  const viewer = harness(); await viewer.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'viewer' });
  assert.throws(() => viewer.client.publishOperation({ operationId: 'op-2', kind: 'edit', payload: {} }), { code: 'READ_ONLY' });
});

test('rejects oversized operations and invalid sequence cursors', async () => {
  const h = harness(); await h.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'editor' });
  assert.throws(() => h.client.publishOperation({ operationId: 'x', kind: 'edit', payload: 'x'.repeat(300000) }), { code: 'OPERATION_TOO_LARGE' });
  assert.throws(() => h.client.publishOperation({ operationId: 'x', kind: 'edit', payload: {}, baseSequence: -1 }), { code: 'INVALID_SEQUENCE' });
});

test('applies authoritative operations once and rejects duplicates, stale and wrong-project frames', async () => {
  const applied = []; const h = harness(); h.client.applyOperation = async (op) => applied.push(op.operationId);
  await h.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'editor' });
  const op = { type: 'operation', projectId: 'p', workspaceId: 'w', operationId: 'op-1', sequence: 1, kind: 'clip.move', payload: {} };
  assert.equal(await h.deliver(op), true); assert.equal(await h.deliver(op), false);
  assert.equal(await h.deliver({ ...op, operationId: 'op-2', sequence: 1 }), false);
  assert.equal(await h.deliver({ ...op, operationId: 'op-3', sequence: 2, projectId: 'other' }), false);
  assert.deepEqual(applied, ['op-1']); assert.equal(h.client.lastSequence, 1);
});

test('tracks presence, expires stale members and handles member-left', async () => {
  let now = 1000; const h = harness('editor', () => now); await h.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'editor' });
  assert.equal(h.client.publishPresence({ selection: 'track-1' }).type, 'presence');
  await h.deliver({ type: 'presence', projectId: 'p', workspaceId: 'w', clientId: 'client-b', userId: 'u2', expiresAt: 5000, patch: { cursor: 12 } });
  assert.equal(h.client.listPresence().length, 1); now = 6000; assert.equal(h.client.listPresence().length, 0);
  await h.deliver({ type: 'presence', projectId: 'p', workspaceId: 'w', clientId: 'client-c', userId: 'u3', expiresAt: 9000, patch: {} });
  await h.deliver({ type: 'member-left', clientId: 'client-c' }); assert.equal(h.client.listPresence().length, 0);
});

test('disconnect closes transport and clears session state', async () => {
  const h = harness(); await h.client.connect({ projectId: 'p', workspaceId: 'w', userId: 'u', role: 'editor' }); h.client.disconnect();
  assert.equal(h.wasClosed(), true); assert.equal(h.client.state, 'disconnected');
  assert.throws(() => h.client.publishPresence({}), { code: 'NOT_CONNECTED' });
});

test('WebSocket adapter rejects insecure endpoints and requires a WebSocket implementation', () => {
  assert.throws(() => createWebSocketCollaborationAdapter({ endpoint: 'https://example.com' }), /wss:\/\//);
  assert.throws(() => createWebSocketCollaborationAdapter({ endpoint: 'wss://example.com', WebSocketImpl: null }), /WebSocket is unavailable/);
});
