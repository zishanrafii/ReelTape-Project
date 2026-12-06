const ROLES = new Set(['owner', 'editor', 'viewer']);
const WRITE_ROLES = new Set(['owner', 'editor']);
const MAX_OPERATION_BYTES = 256 * 1024;
const MAX_PRESENCE_TTL = 60_000;

export class CollaborationError extends Error {
  constructor(message, code = 'COLLABORATION_ERROR') { super(message); this.name = 'CollaborationError'; this.code = code; }
}

function safeId(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || /[\u0000-\u001f/\\]/.test(value) || value === '.' || value === '..') {
    throw new CollaborationError(`${label} is invalid.`, 'INVALID_ID');
  }
  return value.trim();
}

function jsonSize(value) {
  try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; }
  catch { return Infinity; }
}

/**
 * Provider-neutral real-time collaboration coordinator.
 * Adapter contract: connect({ onMessage, onClose }) -> { send(message), close() }.
 * Server MUST authenticate membership, authorize every operation, assign authoritative
 * sequence numbers, deduplicate operationId, and broadcast accepted operations. This
 * browser coordinator is not a security boundary and never mutates local projects itself.
 */
export class RealtimeCollaboration {
  constructor({ adapterFactory, applyOperation = async () => {}, onPresence = () => {}, now = () => Date.now(), clientId, presenceTtl = 20_000 } = {}) {
    if (typeof adapterFactory !== 'function') throw new TypeError('A collaboration adapter factory is required.');
    this.adapterFactory = adapterFactory;
    this.applyOperation = applyOperation;
    this.onPresence = onPresence;
    this.now = now;
    this.clientId = safeId(clientId || `client-${Math.random().toString(36).slice(2)}`, 'Client id');
    this.presenceTtl = Math.min(MAX_PRESENCE_TTL, Math.max(1000, Number(presenceTtl) || 20_000));
    this.connection = null;
    this.context = null;
    this.listeners = new Set();
    this.seenOperations = new Set();
    this.lastSequence = 0;
    this.presence = new Map();
    this.state = 'disconnected';
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(event) { for (const listener of this.listeners) { try { listener(event); } catch (_) { /* isolate observers */ } } }

  async connect({ projectId, workspaceId, userId, role = 'viewer', displayName = 'Collaborator', sinceSequence = 0 } = {}) {
    if (this.connection) throw new CollaborationError('A collaboration session is already connected.', 'ALREADY_CONNECTED');
    projectId = safeId(projectId, 'Project id'); workspaceId = safeId(workspaceId, 'Workspace id'); userId = safeId(userId, 'User id');
    if (!ROLES.has(role)) throw new CollaborationError('The collaboration role is invalid.', 'INVALID_ROLE');
    if (!Number.isSafeInteger(sinceSequence) || sinceSequence < 0) throw new CollaborationError('The sequence cursor is invalid.', 'INVALID_SEQUENCE');
    const context = { projectId, workspaceId, userId, role, displayName: String(displayName).slice(0, 80), sinceSequence };
    this.context = context; this.state = 'connecting'; this.emit({ type: 'state', state: this.state });
    try {
      const connection = await this.adapterFactory({ ...context, clientId: this.clientId,
        onMessage: (message) => this.receive(message), onClose: (reason) => this.handleClose(reason) });
      if (!connection || typeof connection.send !== 'function' || typeof connection.close !== 'function') throw new CollaborationError('The collaboration adapter returned an invalid connection.', 'INVALID_ADAPTER');
      this.connection = connection; this.state = 'connected';
      this.send({ type: 'join', ...context, clientId: this.clientId });
      this.emit({ type: 'state', state: this.state, context });
      return { state: this.state, context };
    } catch (error) { this.context = null; this.state = 'disconnected'; this.emit({ type: 'state', state: this.state, error }); throw error; }
  }

  send(message) {
    if (!this.connection || this.state !== 'connected') throw new CollaborationError('Collaboration is not connected.', 'NOT_CONNECTED');
    this.connection.send(message);
  }

  publishOperation({ operationId, kind, payload, baseSequence = this.lastSequence } = {}) {
    if (!this.context || this.state !== 'connected') throw new CollaborationError('Collaboration is not connected.', 'NOT_CONNECTED');
    if (!WRITE_ROLES.has(this.context.role)) throw new CollaborationError('Viewer access cannot publish edits.', 'READ_ONLY');
    operationId = safeId(operationId, 'Operation id'); kind = safeId(kind, 'Operation type');
    if (!Number.isSafeInteger(baseSequence) || baseSequence < 0) throw new CollaborationError('The operation sequence is invalid.', 'INVALID_SEQUENCE');
    const operation = { type: 'operation', operationId, projectId: this.context.projectId, workspaceId: this.context.workspaceId,
      clientId: this.clientId, userId: this.context.userId, kind, payload, baseSequence, createdAt: this.now() };
    if (jsonSize(operation) > MAX_OPERATION_BYTES) throw new CollaborationError('This collaboration operation is too large.', 'OPERATION_TOO_LARGE');
    this.send(operation);
    return operation;
  }

  publishPresence(patch = {}) {
    if (!this.context || this.state !== 'connected') throw new CollaborationError('Collaboration is not connected.', 'NOT_CONNECTED');
    const presence = { type: 'presence', projectId: this.context.projectId, workspaceId: this.context.workspaceId,
      clientId: this.clientId, userId: this.context.userId, displayName: this.context.displayName,
      patch: { ...patch }, expiresAt: this.now() + this.presenceTtl };
    if (jsonSize(presence) > 8 * 1024) throw new CollaborationError('Presence update is too large.', 'PRESENCE_TOO_LARGE');
    this.send(presence); return presence;
  }

  async receive(message) {
    if (!message || typeof message !== 'object' || !this.context) return false;
    if (message.projectId && message.projectId !== this.context.projectId) return false;
    if (message.workspaceId && message.workspaceId !== this.context.workspaceId) return false;
    if (message.type === 'operation') {
      if (typeof message.operationId !== 'string' || this.seenOperations.has(message.operationId)) return false;
      if (!Number.isSafeInteger(message.sequence) || message.sequence <= this.lastSequence) return false;
      if (jsonSize(message) > MAX_OPERATION_BYTES) return false;
      this.seenOperations.add(message.operationId);
      if (this.seenOperations.size > 5000) this.seenOperations.delete(this.seenOperations.values().next().value);
      this.lastSequence = message.sequence;
      await this.applyOperation(message);
      this.emit({ type: 'operation', operation: message, sequence: this.lastSequence });
      return true;
    }
    if (message.type === 'presence' && typeof message.clientId === 'string' && message.clientId !== this.clientId) {
      const expiresAt = Number(message.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= this.now() || expiresAt > this.now() + MAX_PRESENCE_TTL) return false;
      const item = { clientId: message.clientId, userId: String(message.userId || '').slice(0, 160),
        displayName: String(message.displayName || 'Collaborator').slice(0, 80), patch: message.patch && typeof message.patch === 'object' ? message.patch : {}, expiresAt };
      this.presence.set(item.clientId, item); this.onPresence(this.listPresence()); this.emit({ type: 'presence', presence: item }); return true;
    }
    if (message.type === 'member-left' && typeof message.clientId === 'string') {
      this.presence.delete(message.clientId); this.onPresence(this.listPresence()); this.emit({ type: 'member-left', clientId: message.clientId }); return true;
    }
    if (message.type === 'ack' && Number.isSafeInteger(message.sequence) && message.sequence > this.lastSequence) {
      this.lastSequence = message.sequence; this.emit({ type: 'sequence', sequence: this.lastSequence }); return true;
    }
    return false;
  }

  listPresence() {
    const now = this.now();
    for (const [id, item] of this.presence) if (item.expiresAt <= now) this.presence.delete(id);
    return [...this.presence.values()];
  }

  handleClose(reason) { this.connection = null; this.state = 'disconnected'; this.emit({ type: 'state', state: this.state, reason }); }

  disconnect() {
    const connection = this.connection; this.connection = null; this.state = 'disconnected'; this.presence.clear();
    this.context = null; this.seenOperations.clear();
    try { connection?.send?.({ type: 'leave', clientId: this.clientId }); } catch (_) { /* best effort */ }
    try { connection?.close?.(); } catch (_) { /* best effort */ }
    this.emit({ type: 'state', state: this.state });
  }
}

/** Browser WebSocket transport. Endpoint must be explicitly configured and use wss://. */
export function createWebSocketCollaborationAdapter({ endpoint, tokenProvider, WebSocketImpl = globalThis.WebSocket } = {}) {
  if (typeof endpoint !== 'string' || !/^wss:\/\//i.test(endpoint)) throw new TypeError('Collaboration endpoint must use wss://.');
  if (typeof WebSocketImpl !== 'function') throw new TypeError('WebSocket is unavailable.');
  return async ({ onMessage, onClose, ...session }) => {
    const token = typeof tokenProvider === 'function' ? await tokenProvider() : null;
    const url = new URL(endpoint); url.searchParams.set('projectId', session.projectId); url.searchParams.set('workspaceId', session.workspaceId);
    const socket = new WebSocketImpl(url.toString());
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new CollaborationError('Collaboration connection timed out.', 'CONNECT_TIMEOUT')), 10_000);
      socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timeout); reject(new CollaborationError('Could not connect to the collaboration service.', 'CONNECT_FAILED')); }, { once: true });
    });
    if (token) socket.send(JSON.stringify({ type: 'authenticate', token }));
    socket.addEventListener('message', (event) => { try { onMessage(JSON.parse(event.data)); } catch (_) { /* ignore malformed frames */ } });
    socket.addEventListener('close', (event) => onClose?.({ code: event.code, reason: event.reason }));
    return { send(message) { if (socket.readyState !== WebSocketImpl.OPEN) throw new CollaborationError('Collaboration connection is not open.', 'SOCKET_NOT_OPEN'); socket.send(JSON.stringify(message)); }, close() { socket.close(1000, 'client disconnect'); } };
  };
}
