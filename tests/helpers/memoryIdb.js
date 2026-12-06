// A small but behaviourally faithful in-memory IndexedDB, used ONLY by Node tests (no IndexedDB
// exists in Node and no package can be installed offline). It implements the subset ReelTape uses:
// versioned open + upgrade, object stores (inline keyPath incl. compound), indexes (multiEntry),
// put/get/delete/getAll/getAllKeys/count/openCursor, IDBKeyRange, transactions that
//   - auto-commit when their request queue drains (and go INACTIVE afterwards),
//   - run strictly one at a time,
//   - roll back completely on abort,
//   - store/return structured-clone copies.
// Fault injection: idb.injectFault({ match(op), error, freeze }) fails a matching put/delete; with
// `freeze` the database also stops answering (simulates the browser dying mid-save) until thaw().
// Correctness of this fake against REAL IndexedDB is cross-checked: the same scenarios run in
// Chromium (tests/browser/phase3-prompt03.browser.mjs).

const rank = (v) => (typeof v === 'number' ? 1 : v instanceof Date ? 2 : typeof v === 'string' ? 3 : Array.isArray(v) ? 5 : 4);
export function cmp(a, b) {
  const ra = rank(a); const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 5) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; }
    return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
const enc = (k) => JSON.stringify(k);

export class FakeKeyRange {
  constructor(lower, upper, lowerOpen, upperOpen) { this.lower = lower; this.upper = upper; this.lowerOpen = !!lowerOpen; this.upperOpen = !!upperOpen; }
  static only(v) { return new FakeKeyRange(v, v, false, false); }
  static bound(l, u, lo, uo) { return new FakeKeyRange(l, u, lo, uo); }
  static lowerBound(l, o) { return new FakeKeyRange(l, undefined, o, false); }
  static upperBound(u, o) { return new FakeKeyRange(undefined, u, false, o); }
  includes(k) {
    if (this.lower !== undefined) { const c = cmp(k, this.lower); if (c < 0 || (c === 0 && this.lowerOpen)) return false; }
    if (this.upper !== undefined) { const c = cmp(k, this.upper); if (c > 0 || (c === 0 && this.upperOpen)) return false; }
    return true;
  }
}
const inRange = (range, key) => (range == null ? true : (range instanceof FakeKeyRange ? range.includes(key) : cmp(key, range) === 0));

const getPath = (value, path) => path.split('.').reduce((o, p) => (o == null ? undefined : o[p]), value);
function primaryKeyOf(store, value) {
  const kp = store.keyPath;
  const k = Array.isArray(kp) ? kp.map((p) => getPath(value, p)) : getPath(value, kp);
  if (k === undefined || (Array.isArray(k) && k.some((x) => x === undefined))) throw new DOMException('Evaluating the object store\'s key path did not yield a value.', 'DataError');
  return k;
}
function indexKeys(index, value) {
  const raw = getPath(value, index.keyPath);
  if (raw === undefined || raw === null) return [];
  if (index.multiEntry && Array.isArray(raw)) { const seen = new Map(); raw.forEach((x) => seen.set(enc(x), x)); return [...seen.values()]; }
  return [raw];
}

class Request {
  constructor() { this.result = undefined; this.error = null; this.onsuccess = null; this.onerror = null; this.readyState = 'pending'; }
}

class Tx {
  constructor(db, names, mode) {
    this.db = db; this.mode = mode; this.names = names; this.error = null;
    this.queue = []; this.undo = []; this.state = 'waiting'; this.oncomplete = null; this.onabort = null; this.onerror = null;
    this.running = false;
  }
  objectStore(name) {
    if (!this.names.includes(name)) throw new DOMException(`Object store ${name} is not in this transaction's scope.`, 'NotFoundError');
    return new Store(this, this.db._data.stores.get(name));
  }
  abort() { if (this.state === 'finished') throw new DOMException('The transaction has finished.', 'InvalidStateError'); this._abort(this.error || null); }
  _abort(err) {
    if (this.state === 'finished') return;
    this.state = 'finished';
    for (let i = this.undo.length - 1; i >= 0; i--) this.undo[i]();
    this.error = err;
    // Real IndexedDB fires an AbortError on every request that was still pending.
    const pending = this.queue; this.queue = [];
    pending.forEach(({ req }) => {
      req.error = new DOMException('The transaction was aborted, so the request cannot be fulfilled.', 'AbortError'); req.readyState = 'done';
      setImmediate(() => { if (req.onerror) req.onerror({ target: req }); });
    });
    this.db._factory._release(this);
    setImmediate(() => { if (this.onabort) this.onabort({ target: this }); });
  }
  _enqueue(fn, req) {
    if (this.state === 'finished' || (this.state === 'committing')) throw new DOMException('The transaction is not active.', 'TransactionInactiveError');
    this.queue.push({ fn, req });
    this._pump();
  }
  _pump() {
    if (this.state === 'waiting' || this.running || this.state === 'finished') return;
    if (!this.queue.length) { this._scheduleCommit(); return; }
    this.running = true;
    const item = this.queue.shift();
    setImmediate(() => {
      if (this.state === 'finished') { this.running = false; return; }
      const f = this.db._factory;
      try {
        if (f.frozen) throw Object.assign(new DOMException('The database connection is closed.', 'InvalidStateError'), { _frozen: true });
        item.fn(item.req);
      } catch (e) {
        item.req.error = e; item.req.readyState = 'done';
        if (item.req.onerror) { try { item.req.onerror({ target: item.req }); } catch (_) { /* ignore */ } }
        this.running = false;
        this._abort(e);
        return;
      }
      this.running = false;
      this._pump();
    });
  }
  _scheduleCommit() {
    if (this._commitTimer) return;
    this._commitTimer = setImmediate(() => {
      this._commitTimer = null;
      if (this.state === 'finished' || this.queue.length || this.running) { if (this.state !== 'finished') this._pump(); return; }
      this.state = 'committing';
      const f = this.db._factory;
      if (f.frozen) { this._abort(new DOMException('The database connection is closed.', 'InvalidStateError')); return; }
      if (f._commitFault) { const e = f._commitFault(this); if (e) { this._abort(e); return; } }
      this.state = 'finished';
      f._release(this);
      setImmediate(() => { if (this.oncomplete) this.oncomplete({ target: this }); });
    });
  }
}

function succeed(req, result) {
  req.result = result; req.readyState = 'done';
  if (req.onsuccess) req.onsuccess({ target: req });
}

class Store {
  constructor(tx, data) { this.tx = tx; this.data = data; this.name = data.name; this.keyPath = data.keyPath; }
  get indexNames() { return { contains: (n) => this.data.indexes.has(n) }; }
  _write(op) {
    if (this.tx.mode === 'readonly') throw new DOMException('The transaction is read-only.', 'ReadOnlyError');
    if (this.tx.db._factory._fault && this.tx.db._factory._fault.mutate) return; // silent-corruption faults never throw
    const f = this.tx.db._factory; f.opCount++;
    if (op.type === 'put') f.puts[this.name] = (f.puts[this.name] || 0) + 1;
    if (f._fault && f._fault.match({ ...op, store: this.name, count: f.opCount })) {
      const fault = f._fault;
      if (fault.once) f._fault = null;
      if (fault.freeze) f.frozen = true;
      throw fault.error();
    }
  }
  put(value) {
    const f = this.tx.db._factory;
    // `sync` faults throw straight out of put(), like a real DataCloneError / TransactionInactiveError would.
    if (f._fault && f._fault.sync && this.tx.mode !== 'readonly' && f._fault.match({ type: 'put', value, store: this.name, count: ++f.opCount })) {
      if (f._fault.once) f._fault = null; throw new DOMException('synchronous put failure', 'DataCloneError');
    }
    const req = new Request();
    this.tx._enqueue(() => {
      this._write({ type: 'put', value });
      const key = primaryKeyOf(this, value);
      const k = enc(key); const prev = this.data.rows.get(k);
      let stored = structuredClone(value);
      const flt = this.tx.db._factory._fault;   // silent corruption: the write "succeeds" but the stored bytes are wrong
      if (flt && flt.mutate && flt.match({ type: 'put', store: this.name, value, count: ++this.tx.db._factory.opCount })) stored = flt.mutate(stored);
      this.data.rows.set(k, { key, value: stored });
      this.tx.undo.push(() => { if (prev) this.data.rows.set(k, prev); else this.data.rows.delete(k); });
      succeed(req, key);
    }, req);
    return req;
  }
  delete(keyOrRange) {
    const req = new Request();
    this.tx._enqueue(() => {
      this._write({ type: 'delete', key: keyOrRange });
      for (const [k, row] of [...this.data.rows]) {
        if (inRange(keyOrRange, row.key)) { this.data.rows.delete(k); this.tx.undo.push(() => this.data.rows.set(k, row)); }
      }
      succeed(req, undefined);
    }, req);
    return req;
  }
  _read() { const r = this.tx.db._factory.reads; r[this.name] = (r[this.name] || 0) + 1; }
  _sorted(range) { this._read(); return [...this.data.rows.values()].filter((r) => inRange(range, r.key)).sort((a, b) => cmp(a.key, b.key)); }
  get(key) { const req = new Request(); this.tx._enqueue(() => { this._read(); const r = this.data.rows.get(enc(key)); succeed(req, r ? structuredClone(r.value) : undefined); }, req); return req; }
  getAll(range) { const req = new Request(); this.tx._enqueue(() => succeed(req, this._sorted(range).map((r) => structuredClone(r.value))), req); return req; }
  getAllKeys(range) { const req = new Request(); this.tx._enqueue(() => succeed(req, this._sorted(range).map((r) => r.key)), req); return req; }
  count(range) { const req = new Request(); this.tx._enqueue(() => succeed(req, this._sorted(range).length), req); return req; }
  openCursor(range) {
    const req = new Request();
    this.tx._enqueue(() => {
      const rows = this._sorted(range); let i = 0;
      const step = () => {
        if (i >= rows.length) { succeed(req, null); return; }
        const row = rows[i++];
        const cursor = { key: row.key, primaryKey: row.key, value: structuredClone(row.value), continue: () => { this.tx._enqueue(step, req); } };
        succeed(req, cursor);
      };
      step();
    }, req);
    return req;
  }
  index(name) {
    const idx = this.data.indexes.get(name);
    if (!idx) throw new DOMException(`No index named ${name}`, 'NotFoundError');
    const rowsFor = (range) => {
      const out = [];
      for (const row of this.data.rows.values()) for (const ik of indexKeys(idx, row.value)) if (inRange(range, ik)) out.push({ ik, row });
      return out.sort((a, b) => cmp(a.ik, b.ik) || cmp(a.row.key, b.row.key));
    };
    const tx = this.tx;
    return {
      getAll: (range) => { const req = new Request(); tx._enqueue(() => succeed(req, rowsFor(range).map((x) => structuredClone(x.row.value))), req); return req; },
      getAllKeys: (range) => { const req = new Request(); tx._enqueue(() => succeed(req, rowsFor(range).map((x) => x.row.key)), req); return req; },
      count: (range) => { const req = new Request(); tx._enqueue(() => succeed(req, rowsFor(range).length), req); return req; }
    };
  }
  createIndex(name, keyPath, opts = {}) { this.data.indexes.set(name, { name, keyPath, multiEntry: !!opts.multiEntry }); return {}; }
}

class Db {
  constructor(factory, data) {
    this._factory = factory; this._data = data; this.onversionchange = null; this.onclose = null; this.closed = false;
    const self = this;
    this.objectStoreNames = { contains: (n) => self._data.stores.has(n) };
  }
  get version() { return this._data.version; }
  createObjectStore(name, { keyPath }) {
    const data = { name, keyPath, rows: new Map(), indexes: new Map() };
    this._data.stores.set(name, data);
    return new Store(this._upgradeTx, data);
  }
  transaction(names, mode = 'readonly') {
    if (this.closed) throw new DOMException('The database connection is closing.', 'InvalidStateError');
    if (this._factory.frozen) throw new DOMException('The database connection is closed.', 'InvalidStateError');
    const list = Array.isArray(names) ? names : [names];
    for (const n of list) if (!this._data.stores.has(n)) throw new DOMException(`Object store ${n} not found`, 'NotFoundError');
    const tx = new Tx(this, list, mode);
    this._factory._acquire(tx);
    return tx;
  }
  close() { this.closed = true; }
}

export class MemoryIDBFactory {
  constructor() {
    this.dbs = new Map(); this.frozen = false; this._queue = []; this._active = null; this.opCount = 0;
    this._fault = null; this._commitFault = null; this.reads = {}; this.puts = {};
  }
  // ---- serialisation of transactions ----
  _acquire(tx) {
    this._queue.push(tx);
    this._next();
  }
  _next() {
    if (this._active || !this._queue.length) return;
    const tx = this._queue.shift();
    if (tx.state === 'finished') { this._next(); return; }
    this._active = tx; tx.state = 'active';
    setImmediate(() => tx._pump());
  }
  _release(tx) { if (this._active === tx) { this._active = null; setImmediate(() => this._next()); } }
  // ---- fault injection ----
  injectFault(f) { this._fault = f; }
  resetCounters() { this.reads = {}; this.puts = {}; }
  clearFault() { this._fault = null; }
  injectCommitFault(fn) { this._commitFault = fn; }
  thaw() { this.frozen = false; this._fault = null; this._commitFault = null; this._queue = []; this._active = null; }
  // The browser/tab dies: every open transaction rolls back and nothing answers until thaw().
  crash() {
    this.frozen = true;
    if (this._active) this._active._abort(new DOMException('crashed', 'AbortError'));
    this._queue.forEach((t) => t._abort(new DOMException('crashed', 'AbortError')));
  }
  // ---- IDBFactory ----
  open(name, version) {
    const req = new Request(); req.transaction = null;
    setImmediate(() => {
      try {
        if (this.frozen) throw new DOMException('closed', 'InvalidStateError');
        let data = this.dbs.get(name); const oldVersion = data ? data.version : 0;
        if (!data) { data = { version: 0, stores: new Map() }; this.dbs.set(name, data); }
        const db = new Db(this, data);
        if (version > oldVersion) {
          const up = new Tx(db, [...data.stores.keys()], 'versionchange'); up.state = 'active';
          db._upgradeTx = up;
          up.objectStore = (n) => new Store(up, data.stores.get(n));
          req.transaction = up; req.result = db;
          data.version = version;
          if (req.onupgradeneeded) req.onupgradeneeded({ oldVersion, newVersion: version, target: req });
          // drain upgrade requests (cursor backfills) before success
          const finish = () => {
            if (up.queue.length || up.running) { setImmediate(finish); return; }
            succeed(req, db);
          };
          up.state = 'active'; up._pump(); setImmediate(finish);
        } else succeed(req, db);
      } catch (e) { req.error = e; if (req.onerror) req.onerror({ target: req }); }
    });
    return req;
  }
}
