// Phase 10 — Performance: a small client around waveformWorker.js that
// (a) caches computed peaks per-AudioBuffer-per-width so re-rendering the
// timeline (drag, trim, select) doesn't rescan every clip's samples again,
// and (b) falls back to an inline synchronous computation if Workers
// aren't available, so nothing ever silently fails to draw.

const supportsWorker = typeof Worker !== 'undefined';
let worker = null;
let nextId = 1;
const pending = new Map();
// WeakMap so peak caches are garbage-collected automatically once a
// track's AudioBuffer is no longer referenced (e.g. track deleted).
const cache = new WeakMap();

function ensureWorker() {
  if (worker || !supportsWorker) return worker;
  try {
    worker = new Worker(new URL('./waveformWorker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, mins, maxs } = e.data;
      const resolve = pending.get(id);
      if (resolve) { pending.delete(id); resolve({ mins, maxs }); }
    };
    worker.onerror = () => { worker = null; }; // fall back to sync path from here on
  } catch {
    worker = null;
  }
  return worker;
}

function computePeaksSync(data, width) {
  const len = data.length;
  const step = Math.max(1, Math.ceil(len / width));
  const mins = new Float32Array(width);
  const maxs = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const start = x * step;
    if (start >= len) { mins[x] = 0; maxs[x] = 0; continue; }
    const end = Math.min(len, start + step);
    let min = 1, max = -1;
    for (let i = start; i < end; i++) {
      const v = data[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    mins[x] = min; maxs[x] = max;
  }
  return { mins, maxs };
}

/**
 * Resolves to { mins: Float32Array, maxs: Float32Array } of per-pixel-column
 * peaks for `audioBuffer` at the given `width`. Cached per (buffer, width);
 * a new AudioBuffer instance (e.g. after a trim/normalize that produces a
 * fresh buffer) naturally gets a fresh cache entry.
 */
export function getPeaksCached(audioBuffer, width, channel = 0) {
  if (!audioBuffer || width <= 0) return Promise.resolve(null);
  const w = Math.floor(width);
  let byWidth = cache.get(audioBuffer);
  if (!byWidth) { byWidth = new Map(); cache.set(audioBuffer, byWidth); }
  const hit = byWidth.get(w);
  if (hit) return Promise.resolve(hit);

  const data = audioBuffer.getChannelData(channel);
  const wk = ensureWorker();
  if (!wk) {
    const result = computePeaksSync(data, w);
    byWidth.set(w, result);
    return Promise.resolve(result);
  }

  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, (result) => { byWidth.set(w, result); resolve(result); });
    // Copy the channel data before transferring: the AudioBuffer's own
    // backing Float32Array must never be detached, since the buffer may
    // still be actively played or edited elsewhere.
    const copy = data.slice();
    wk.postMessage({ id, channelData: copy, width: w }, [copy.buffer]);
  });
}

/**
 * Draws a static waveform for `audioBuffer` directly into `canvas` via
 * `canvas.transferControlToOffscreen()`, when supported: both the peak
 * scan *and* the actual 2D drawing then happen on the Worker, so the main
 * thread does no waveform work at all beyond posting the message. Returns
 * `true` if it handled the draw (fire-and-forget), or `false` if the
 * browser doesn't support OffscreenCanvas transfer — callers should fall
 * back to `getPeaksCached()` + painting on the 2D canvas themselves.
 */
export function paintWaveformOffscreen(canvas, audioBuffer, color) {
  if (!audioBuffer) return false;
  const wk = ensureWorker();
  if (!wk || typeof canvas.transferControlToOffscreen !== 'function') return false;

  const data = audioBuffer.getChannelData(0);
  const copy = data.slice();
  const offscreen = canvas.transferControlToOffscreen();
  wk.postMessage(
    { type: 'paint', offscreen, channelData: copy, width: canvas.width, height: canvas.height, color },
    [offscreen, copy.buffer],
  );
  return true;
}
