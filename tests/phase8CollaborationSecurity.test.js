import test from 'node:test';
import assert from 'node:assert/strict';
import { CollaborationAuthority, CollaborationAuthorityError } from '../server/collaborationAuthority.js';

function setup({ role = 'editor', clock = () => 1000, ...options } = {}) {
  const authority = new CollaborationAuthority({
    verifyToken: async (token) => token === 'valid' ? { sub: 'user-1' } : null,
    resolveMembership: async ({ userId, projectId, workspaceId }) => userId === 'user-1' && projectId === 'p1' && workspaceId === 'w1' ? { role } : null,
    clock, ...options,
  });
  return authority;
}
async function join(authority, clientId = 'c1', sinceSequence = 0) {
  return authority.join({ token: 'valid', origin: 'https://app.example', projectId: 'p1', workspaceId: 'w1', clientId, sinceSequence });
}
function frame(overrides = {}) { return { type: 'operation', projectId: 'p1', workspaceId: 'w1', operationId: 'op1', kind: 'track.rename', payload: { name: 'Vocal' }, baseSequence: 0, ...overrides }; }

test('requires a verified identity and trusted project membership', async () => {
  const a = setup();
  await assert.rejects(() => a.join({ token: 'bad', projectId: 'p1', workspaceId: 'w1', clientId: 'c' }), { code: 'UNAUTHENTICATED' });
  await assert.rejects(() => a.join({ token: 'valid', projectId: 'else', workspaceId: 'w1', clientId: 'c' }), { code: 'FORBIDDEN' });
});

test('enforces origin allowlist and rejects malformed identifiers', async () => {
  const a = setup({ allowedOrigins: ['https://trusted.example'] });
  await assert.rejects(() => join(a), { code: 'ORIGIN_DENIED' });
  await assert.rejects(() => a.join({ token: 'valid', origin: 'https://trusted.example', projectId: '../p', workspaceId: 'w1', clientId: 'c' }), { code: 'INVALID_ID' });
});

test('assigns authoritative sequence numbers and deduplicates operation ids', async () => {
  const a = setup(); const s = await join(a);
  const first = a.publish({ ...s, frame: frame() });
  assert.equal(first.accepted, true); assert.equal(first.operation.sequence, 1); assert.equal(first.operation.userId, 'user-1');
  const duplicate = a.publish({ ...s, frame: frame() });
  assert.equal(duplicate.accepted, false); assert.equal(duplicate.duplicate, true); assert.equal(duplicate.operation.sequence, 1);
});

test('rejects viewer edits, forged scope, future revisions and denied operation kinds', async () => {
  const viewer = setup({ role: 'viewer' }); const v = await join(viewer);
  assert.throws(() => viewer.publish({ ...v, frame: frame() }), { code: 'READ_ONLY' });
  const a = setup({ authorizeOperation: ({ operation }) => operation.kind !== 'project.delete' }); const s = await join(a);
  assert.throws(() => a.publish({ ...s, frame: frame({ projectId: 'p2' }) }), { code: 'SCOPE_MISMATCH' });
  assert.throws(() => a.publish({ ...s, frame: frame({ baseSequence: 9 }) }), { code: 'INVALID_BASE_SEQUENCE' });
  assert.throws(() => a.publish({ ...s, frame: frame({ kind: 'project.delete' }) }), { code: 'OPERATION_DENIED' });
});

test('replays operations after reconnect and requests snapshot when history has expired', async () => {
  const a = setup({ historyLimit: 2 }); const s = await join(a);
  for (let i = 1; i <= 3; i++) a.publish({ ...s, frame: frame({ operationId: `op${i}`, baseSequence: i - 1 }) });
  const replay = await join(a, 'c2', 1); assert.equal(replay.recovery.mode, 'replay'); assert.deepEqual(replay.recovery.operations.map((x) => x.sequence), [2, 3]);
  const snapshot = await join(a, 'c3', 0); assert.equal(snapshot.recovery.mode, 'snapshot-required');
});

test('applies per-client rate limits and supports revocation', async () => {
  let now = 1000; const a = setup({ clock: () => now, rateLimit: { windowMs: 1000, max: 1 } }); const s = await join(a);
  a.publish({ ...s, frame: frame() });
  assert.throws(() => a.publish({ ...s, frame: frame({ operationId: 'op2' }) }), { code: 'RATE_LIMITED' });
  now += 1001; assert.equal(a.revokeClient('c1'), true);
  assert.throws(() => a.publish({ ...s, frame: frame({ operationId: 'op3' }) }), { code: 'SESSION_REVOKED' });
});

test('bounds frames and validates operation identifiers', async () => {
  const a = setup(); const s = await join(a);
  assert.throws(() => a.publish({ ...s, frame: frame({ payload: 'x'.repeat(300000) }) }), { code: 'INVALID_FRAME' });
  assert.throws(() => a.publish({ ...s, frame: frame({ operationId: '../bad' }) }), { code: 'INVALID_ID' });
});

test('leaves room membership cleanly', async () => {
  const a = setup(); const s = await join(a); assert.equal(a.leave(s), true); assert.equal(a.leave(s), false);
});
