import { randomUUID } from 'node:crypto';

const ROLES = new Set(['owner', 'editor', 'viewer']);
const WRITE_ROLES = new Set(['owner', 'editor']);
const MAX_FRAME_BYTES = 256 * 1024;
const MAX_HISTORY = 2000;
const DEFAULT_RATE = { windowMs: 10_000, max: 120 };

export class CollaborationAuthorityError extends Error {
  constructor(message, code = 'COLLAB_AUTHORITY_ERROR') { super(message); this.name = 'CollaborationAuthorityError'; this.code = code; }
}

function boundedId(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || /[\u0000-\u001f/\\]/.test(value)) throw new CollaborationAuthorityError(`${label} is invalid.`, 'INVALID_ID');
  return value.trim();
}
function byteLength(value) {
  try { return Buffer.byteLength(JSON.stringify(value), 'utf8'); } catch { return Infinity; }
}

/**
 * Server-side authority for a WebSocket collaboration endpoint.
 * The host must provide real token verification and a trusted membership lookup.
 * Never accept userId/role from an unverified browser frame.
 */
export class CollaborationAuthority {
  constructor({ verifyToken, resolveMembership, allowedOrigins = [], clock = () => Date.now(), rateLimit = DEFAULT_RATE, historyLimit = MAX_HISTORY, authorizeOperation = () => true } = {}) {
    if (typeof verifyToken !== 'function' || typeof resolveMembership !== 'function') throw new TypeError('Token verification and membership resolution are required.');
    this.verifyToken = verifyToken;
    this.resolveMembership = resolveMembership;
    this.allowedOrigins = new Set(allowedOrigins);
    this.clock = clock;
    this.rateLimit = { windowMs: Math.max(1000, rateLimit?.windowMs || DEFAULT_RATE.windowMs), max: Math.max(1, rateLimit?.max || DEFAULT_RATE.max) };
    this.historyLimit = Math.max(1, Math.min(MAX_HISTORY, historyLimit));
    this.authorizeOperation = authorizeOperation;
    this.rooms = new Map();
    this.clients = new Map();
  }

  async join({ token, origin, projectId, workspaceId, clientId, sinceSequence = 0 } = {}) {
    projectId = boundedId(projectId, 'Project id'); workspaceId = boundedId(workspaceId, 'Workspace id'); clientId = boundedId(clientId, 'Client id');
    if (this.allowedOrigins.size && !this.allowedOrigins.has(origin)) throw new CollaborationAuthorityError('Origin is not allowed.', 'ORIGIN_DENIED');
    if (!Number.isSafeInteger(sinceSequence) || sinceSequence < 0) throw new CollaborationAuthorityError('Invalid recovery cursor.', 'INVALID_SEQUENCE');
    const claims = await this.verifyToken(token);
    if (!claims || typeof claims.sub !== 'string' || !claims.sub.trim()) throw new CollaborationAuthorityError('Authentication is required.', 'UNAUTHENTICATED');
    const membership = await this.resolveMembership({ userId: claims.sub, projectId, workspaceId });
    if (!membership || !ROLES.has(membership.role)) throw new CollaborationAuthorityError('You do not have access to this project.', 'FORBIDDEN');
    const key = `${workspaceId}\u0000${projectId}`;
    let room = this.rooms.get(key);
    if (!room) { room = { key, workspaceId, projectId, sequence: 0, history: [], operations: new Map(), members: new Map() }; this.rooms.set(key, room); }
    const member = { userId: claims.sub, clientId, role: membership.role, joinedAt: this.clock(), lastRateWindow: this.clock(), rateCount: 0 };
    room.members.set(clientId, member); this.clients.set(clientId, room);
    const earliest = room.history[0]?.sequence ?? room.sequence + 1;
    const recovery = sinceSequence < earliest - 1
      ? { mode: 'snapshot-required', sequence: room.sequence, operations: [] }
      : { mode: 'replay', sequence: room.sequence, operations: room.history.filter((op) => op.sequence > sinceSequence) };
    return { room, member, recovery, presence: [...room.members.values()].map(({ userId, clientId, role }) => ({ userId, clientId, role })) };
  }

  publish({ room, member, frame } = {}) {
    if (!room || !member || room.members.get(member.clientId) !== member) throw new CollaborationAuthorityError('Session is no longer active.', 'SESSION_REVOKED');
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) || byteLength(frame) > MAX_FRAME_BYTES) throw new CollaborationAuthorityError('Invalid or oversized operation.', 'INVALID_FRAME');
    if (frame.type !== 'operation') throw new CollaborationAuthorityError('Only edit operations can be published here.', 'INVALID_FRAME_TYPE');
    if (!WRITE_ROLES.has(member.role)) throw new CollaborationAuthorityError('Viewer access cannot edit.', 'READ_ONLY');
    if (frame.projectId !== room.projectId || frame.workspaceId !== room.workspaceId || frame.userId !== undefined && frame.userId !== member.userId) throw new CollaborationAuthorityError('Operation scope does not match the authenticated session.', 'SCOPE_MISMATCH');
    const now = this.clock();
    if (now - member.lastRateWindow >= this.rateLimit.windowMs) { member.lastRateWindow = now; member.rateCount = 0; }
    member.rateCount += 1;
    if (member.rateCount > this.rateLimit.max) throw new CollaborationAuthorityError('Collaboration rate limit exceeded.', 'RATE_LIMITED');
    const operationId = boundedId(frame.operationId, 'Operation id');
    if (room.operations.has(operationId)) return { accepted: false, duplicate: true, operation: room.operations.get(operationId) };
    if (typeof frame.kind !== 'string' || !/^[a-z][a-z0-9._-]{0,79}$/i.test(frame.kind)) throw new CollaborationAuthorityError('Operation type is invalid.', 'INVALID_OPERATION');
    if (!Number.isSafeInteger(frame.baseSequence) || frame.baseSequence < 0 || frame.baseSequence > room.sequence) throw new CollaborationAuthorityError('Operation is based on an invalid future revision.', 'INVALID_BASE_SEQUENCE');
    if (this.authorizeOperation({ operation: frame, member, room }) !== true) throw new CollaborationAuthorityError('This operation is not permitted.', 'OPERATION_DENIED');
    const operation = { type: 'operation', operationId, projectId: room.projectId, workspaceId: room.workspaceId,
      clientId: member.clientId, userId: member.userId, kind: frame.kind, payload: frame.payload,
      baseSequence: frame.baseSequence, sequence: ++room.sequence, createdAt: now };
    if (byteLength(operation) > MAX_FRAME_BYTES) { room.sequence -= 1; throw new CollaborationAuthorityError('Operation is too large.', 'INVALID_FRAME'); }
    room.history.push(operation); room.operations.set(operationId, operation);
    while (room.history.length > this.historyLimit) { const removed = room.history.shift(); room.operations.delete(removed.operationId); }
    return { accepted: true, duplicate: false, operation };
  }

  leave({ room, member } = {}) {
    if (!room || !member || room.members.get(member.clientId) !== member) return false;
    room.members.delete(member.clientId); this.clients.delete(member.clientId);
    if (!room.members.size && !room.history.length) this.rooms.delete(room.key);
    return true;
  }

  revokeClient(clientId) {
    const room = this.clients.get(clientId); if (!room) return false;
    room.members.delete(clientId); this.clients.delete(clientId); return true;
  }

  static createOperationId() { return randomUUID(); }
}
