// Phase 3 / Prompt 02, Task 5: autosave error handling, status, retry, quota detection, persistent storage.
// Uses the real AutoSaver with a manually-driven clock, and a real process-level unhandledRejection watcher.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutoSaver, SAVE_STATE, describeSaveStatus } from '../src/storage/autosave.js';
import { classifySaveError, isQuotaError, audioBytesOf, LARGE_RECORD_HINT_BYTES } from '../src/storage/saveErrors.js';
import { requestPersistentStorage } from '../src/storage/persistence.js';

// Manually-driven timers: nothing runs until the test fires it.
function fakeTimers() {
  let id = 0; const t = new Map();
  return {
    setTimeout: (fn, ms) => { t.set(++id, { fn, ms, repeat: false }); return id; },
    setInterval: (fn, ms) => { t.set(++id, { fn, ms, repeat: true }); return id; },
    clearTimeout: (i) => t.delete(i), clearInterval: (i) => t.delete(i),
    pending: () => [...t.entries()].map(([i, v]) => ({ id: i, ...v })),
    fire(i) { const e = t.get(i); if (!e) throw new Error('no such timer'); if (!e.repeat) t.delete(i); return e.fn(); },
    fireOneShot() { const e = [...t.entries()].find(([, v]) => !v.repeat); if (!e) throw new Error('no one-shot timer pending'); return this.fire(e[0]); }
  };
}
const quota = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };

function make(tasks, extra = {}) {
  const timers = fakeTimers(); const statuses = []; const failures = []; const recovered = [];
  const saver = new AutoSaver(() => null, {
    tasks, timers, doc: null, win: null, now: () => 1000, requestPersistent: async () => ({ persisted: true }),
    onStatus: (s) => statuses.push(s.state), onFailure: (i, m) => failures.push({ kind: i.kind, ...m }), onRecovered: () => recovered.push(1),
    ...extra
  });
  return { saver, timers, statuses, failures, recovered };
}

test('a failing save never rejects, reports status "error", and is NEVER shown as saved', async () => {
  const { saver, statuses } = make({ save: async () => { throw quota(); } });
  const r = await quiet(() => saver.saveNow());
  assert.equal(r.ok, false);
  assert.equal(saver.status.state, SAVE_STATE.ERROR);
  assert.equal(saver.status.savedAt, null);
  assert.ok(!statuses.includes(SAVE_STATE.SAVED), 'status never passed through "saved"');
  assert.equal(saver.lastSavedAt, null);
  assert.match(describeSaveStatus(saver.status).text, /NOT SAVED/);
});

test('no unhandled promise rejection when a timer-driven autosave fails (the original bug)', async () => {
  const seen = []; const h = (e) => seen.push(e);
  process.on('unhandledRejection', h);
  try {
    const { saver, timers } = make({ save: async () => { throw quota(); }, saveVersion: async () => { throw new Error('boom'); } });
    saver.start();
    const [saveTick, versionTick] = timers.pending().filter((p) => p.repeat);
    await quiet(async () => { timers.fire(saveTick.id); timers.fire(versionTick.id); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seen, [], 'nothing escaped as an unhandled rejection');
    assert.equal(saver.status.state, SAVE_STATE.ERROR);
    saver.stop();
  } finally { process.off('unhandledRejection', h); }
});

test('failure is classified: quota vs too-large vs blocked vs unknown, with plain-language text', () => {
  assert.equal(classifySaveError(quota()).kind, 'quota');
  assert.equal(classifySaveError(Object.assign(new Error('x'), { name: 'NS_ERROR_DOM_QUOTA_REACHED' })).kind, 'quota');
  assert.equal(classifySaveError(Object.assign(new Error('x'), { code: 22 })).kind, 'quota');
  assert.equal(classifySaveError(new Error('Disk quota hit')).kind, 'quota');
  assert.equal(isQuotaError({ name: 'UnknownError', cause: quota() }), true);
  const big = LARGE_RECORD_HINT_BYTES + 5 * 1048576;
  const tooLarge = classifySaveError(Object.assign(new Error('The transaction has finished.'), { name: 'InvalidStateError', audioBytes: big }));
  assert.equal(tooLarge.kind, 'too-large'); assert.equal(tooLarge.retryable, false); assert.match(tooLarge.message, /MB/);
  assert.equal(classifySaveError(Object.assign(new Error('x'), { name: 'InvalidStateError' }), { audioBytes: 1000 }).kind, 'unknown', 'same error on a small project is NOT mislabelled as size');
  assert.equal(classifySaveError(Object.assign(new Error('denied'), { name: 'SecurityError' })).kind, 'storage-unavailable');
  const unk = classifySaveError(new Error('weird'));
  assert.equal(unk.kind, 'unknown'); assert.equal(unk.retryable, true);
  for (const e of [quota(), new Error('weird')]) { const c = classifySaveError(e); assert.ok(c.title && c.message && !/undefined/.test(c.message)); }
  assert.equal(audioBytesOf({ audio: [{ data: new ArrayBuffer(10) }, { data: { size: 5 } }, {}] }), 15);
});

test('failure is announced once per episode (not every 20 s tick)', async () => {
  const { saver, failures } = make({ save: async () => { throw quota(); } });
  await quiet(async () => { await saver.saveNow(); await saver.saveNow(); await saver.saveNow(); });
  assert.equal(failures.length, 3);
  assert.deepEqual(failures.map((f) => f.firstInEpisode), [true, false, false]);
  assert.deepEqual(failures.map((f) => f.attempts), [1, 2, 3]);
});

test('retry: backoff timer is scheduled, runs the save again, and recovery is reported', async () => {
  let ok = false; let calls = 0;
  const { saver, timers, recovered } = make({ save: async () => { calls++; if (!ok) throw new Error('flaky'); return { updatedAt: 5000 }; } });
  await quiet(() => saver.saveNow());
  assert.equal(saver.status.state, SAVE_STATE.ERROR);
  assert.equal(saver.status.retryInMs, 2000, 'first backoff step');
  assert.match(describeSaveStatus(saver.status).text, /Retrying in 2 s/);
  ok = true;
  await timers.fireOneShot();                                // the scheduled retry fires
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2);
  assert.equal(saver.status.state, SAVE_STATE.SAVED);
  assert.equal(saver.status.savedAt, 5000); assert.equal(saver.status.error, null);
  assert.equal(recovered.length, 1);
  assert.equal(timers.pending().filter((p) => !p.repeat).length, 0, 'no stray retry timers left');
});

test('backoff grows and is capped; non-retryable errors (too large) schedule no auto-retry', async () => {
  const { saver, timers } = make({ save: async () => { throw new Error('flaky'); } }, { retryDelaysMs: [10, 20, 30] });
  const delays = [];
  for (let i = 0; i < 5; i++) { await quiet(() => saver.saveNow()); delays.push(saver.status.retryInMs); }
  assert.deepEqual(delays, [10, 20, 30, 30, 30]);
  const big = make({ save: async () => { throw Object.assign(new Error('x'), { name: 'InvalidStateError', audioBytes: LARGE_RECORD_HINT_BYTES + 1 }); } });
  await quiet(() => big.saver.saveNow());
  assert.equal(big.saver.status.retryInMs, null);
  assert.equal(big.timers.pending().filter((p) => !p.repeat).length, 0);
});

test('manual "Retry save" cancels the pending timer and saves immediately', async () => {
  let ok = false;
  const { saver, timers } = make({ save: async () => { if (!ok) throw new Error('x'); return { updatedAt: 9 }; } });
  await quiet(() => saver.saveNow());
  assert.equal(timers.pending().filter((p) => !p.repeat).length, 1);
  ok = true;
  const r = await saver.retryNow();
  assert.equal(r.ok, true); assert.equal(saver.status.state, SAVE_STATE.SAVED);
  assert.equal(timers.pending().filter((p) => !p.repeat).length, 0);
});

test('"saved" is only shown after the write resolves (state is "saving" while pending)', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const { saver } = make({ save: async () => { await gate; return { updatedAt: 42 }; } });
  const p = saver.saveNow();
  await new Promise((r) => setImmediate(r));
  assert.equal(saver.status.state, SAVE_STATE.SAVING);
  assert.equal(saver.status.savedAt, null);
  release(); await p;
  assert.equal(saver.status.state, SAVE_STATE.SAVED); assert.equal(saver.status.savedAt, 42);
});

test('a save that never settles is turned into a failure by the watchdog (does not wedge later saves)', async () => {
  const { saver, timers } = make({ save: () => new Promise(() => {}) }, { taskTimeoutMs: 500 });
  const p = quiet(() => saver.saveNow());
  await new Promise((r) => setImmediate(r));
  await timers.fireOneShot();                                // the watchdog timer
  const r = await p;
  assert.equal(r.ok, false); assert.equal(saver.status.state, SAVE_STATE.ERROR);
  assert.equal(saver._inFlight, null, 'runner is free again');
});

test('overlapping autosave ticks do not run concurrently; manual save waits its turn', async () => {
  let running = 0; let max = 0; let release;
  const gate = new Promise((r) => { release = r; });
  const { saver } = make({ save: async () => { running++; max = Math.max(max, running); await gate; running--; return { updatedAt: 1 }; } });
  const a = saver.saveNow(); const b = saver.saveNow();
  const c = saver.saveManual();
  await new Promise((r) => setImmediate(r));
  assert.equal((await b).skipped, true, 'the second tick was skipped, not stacked');
  release(); await a; await c;
  assert.equal(max, 1);
});

test('"busy" decline keeps an existing error visible; "nothing to save" after a failure means the last save is current', async () => {
  let mode = 'fail';
  const { saver } = make({ save: async () => { if (mode === 'fail') throw new Error('x'); if (mode === 'busy') return { busy: true }; return null; } });
  await quiet(() => saver.saveNow());
  mode = 'busy'; await saver.saveNow();
  assert.equal(saver.status.state, SAVE_STATE.ERROR, 'a project being opened must not flip an error to "saved"');
  mode = 'nothing'; await saver.saveNow();
  assert.notEqual(saver.status.state, SAVE_STATE.ERROR);
});

test('markDirty shows "Unsaved changes" at once and saves after a short debounce', async () => {
  let saves = 0;
  const { saver, timers, statuses } = make({ save: async () => { saves++; return { updatedAt: 7 }; } });
  saver.markDirty(); saver.markDirty();
  assert.equal(saver.status.state, SAVE_STATE.DIRTY);
  assert.equal(timers.pending().filter((p) => !p.repeat).length, 1, 'debounced to one timer');
  await timers.fireOneShot(); await new Promise((r) => setImmediate(r));
  assert.equal(saves, 1); assert.equal(saver.status.state, SAVE_STATE.SAVED);
  assert.ok(statuses.includes(SAVE_STATE.DIRTY));
});

test('markDirty never overwrites an error status with "dirty"', async () => {
  const { saver } = make({ save: async () => { throw new Error('x'); } });
  await quiet(() => saver.saveNow()); saver.markDirty();
  assert.equal(saver.status.state, SAVE_STATE.ERROR);
});

test('persistent storage is requested once, after the first SUCCESSFUL save only', async () => {
  let asked = 0; let fail = true;
  const { saver } = make({ save: async () => { if (fail) throw new Error('x'); return { updatedAt: 3 }; } }, { requestPersistent: async () => { asked++; return { persisted: true }; } });
  await quiet(() => saver.saveNow()); assert.equal(asked, 0, 'not requested while saves fail');
  fail = false; await saver.saveNow(); await saver.saveNow();
  await new Promise((r) => setImmediate(r));
  assert.equal(asked, 1); assert.equal(saver.status.persistent, true);
});

test('requestPersistentStorage: unsupported, already granted, granted on request, denied, and throwing', async () => {
  assert.deepEqual(await requestPersistentStorage(null), { supported: false, persisted: false });
  assert.deepEqual(await requestPersistentStorage({}), { supported: false, persisted: false });
  let persistCalls = 0;
  assert.equal((await requestPersistentStorage({ persisted: async () => true, persist: async () => { persistCalls++; return true; } })).persisted, true);
  assert.equal(persistCalls, 0, 'does not re-prompt when already persistent');
  assert.equal((await requestPersistentStorage({ persisted: async () => false, persist: async () => true })).persisted, true);
  assert.equal((await requestPersistentStorage({ persisted: async () => false, persist: async () => false })).persisted, false);
  const o = console.warn; console.warn = () => {};
  try { const r = await requestPersistentStorage({ persist: async () => { throw new Error('nope'); } }); assert.equal(r.persisted, false); assert.ok(r.error); } finally { console.warn = o; }
});

test('listener exceptions cannot break saving', async () => {
  const { saver } = make({ save: async () => ({ updatedAt: 1 }) }, { onStatus: () => { throw new Error('ui bug'); }, onFailure: () => { throw new Error('ui bug'); } });
  const o = console.error; console.error = () => {};
  try { const r = await saver.saveNow(); assert.equal(r.ok, true); } finally { console.error = o; }
});

test('reset() forgets a previous project\'s error state and timers', async () => {
  const { saver, timers } = make({ save: async () => { throw new Error('x'); } });
  await quiet(() => saver.saveNow());
  saver.reset();
  assert.equal(saver.status.state, SAVE_STATE.IDLE); assert.equal(saver.status.error, null);
  assert.equal(timers.pending().filter((p) => !p.repeat).length, 0);
});

test('describeSaveStatus covers every state', () => {
  const f = (s) => describeSaveStatus(s, { formatTime: () => '12:00' }).text;
  assert.equal(f({ state: 'idle' }), ''); assert.equal(f({ state: 'saving' }), 'Saving…');
  assert.match(f({ state: 'dirty' }), /Unsaved/); assert.equal(f({ state: 'saved', savedAt: 1 }), 'Saved 12:00');
  assert.match(f({ state: 'saved', savedAt: 1, versionSaved: true }), /version/);
  assert.match(f({ state: 'error', error: { title: 'Out of space' }, retryInMs: 5000 }), /NOT SAVED: Out of space\. Retrying in 5 s/);
});
