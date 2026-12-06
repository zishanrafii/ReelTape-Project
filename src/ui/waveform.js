// Draws a live scrolling waveform (from the AnalyserNode) or a static
// waveform rendered from a decoded AudioBuffer (used in the timeline clips
// and take manager thumbnails).
import { getPeaksCached, paintWaveformOffscreen } from '../workers/waveformClient.js';
import { getThemeColors } from './ds/themeColors.js';

export function drawLiveWaveform(canvas, waveformBytes, { active } = {}) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const colors = getThemeColors();          // design tokens, theme-aware, cached
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.lineWidth = 2 * (window.devicePixelRatio || 1);
  ctx.strokeStyle = active ? colors.line : colors.lineIdle;
  ctx.beginPath();
  const slice = w / waveformBytes.length;
  let x = 0;
  for (let i = 0; i < waveformBytes.length; i++) {
    const v = waveformBytes[i] / 128.0;
    const y = (v * h) / 2;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    x += slice;
  }
  ctx.stroke();
}

// Static peak-based waveform for a decoded buffer, drawn into a small canvas
// (clip thumbnails on the timeline, take list previews).
export function drawStaticWaveform(canvas, audioBuffer, color = '#E8A33D') {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!audioBuffer) return;
  const data = audioBuffer.getChannelData(0);
  const step = Math.ceil(data.length / w);
  const mid = h / 2;
  ctx.fillStyle = color;
  for (let x = 0; x < w; x++) {
    let min = 1, max = -1;
    const start = x * step;
    for (let i = 0; i < step; i++) {
      const v = data[start + i] || 0;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    ctx.fillRect(x, mid + min * mid, 1, Math.max(1, (max - min) * mid));
  }
}

function paintPeaks(canvas, { mins, maxs }, color) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const mid = h / 2;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = color;
  for (let x = 0; x < mins.length && x < w; x++) {
    const min = mins[x], max = maxs[x];
    ctx.fillRect(x, mid + min * mid, 1, Math.max(1, (max - min) * mid));
  }
}

// Phase 10: same visual result as `drawStaticWaveform`, but the expensive
// per-pixel min/max scan runs on a Web Worker (`workers/waveformWorker.js`)
// and is cached per (AudioBuffer, width) — so re-rendering the timeline
// while dragging/trimming clips doesn't rescan every clip's samples on
// every frame. Falls back to an inline (still off-render-thread — awaited)
// computation if Workers are unavailable. Canvas is left blank until the
// peaks resolve, then painted — safe to call in a loop that appends many
// clip canvases at once, since each just paints itself when ready.
export async function drawStaticWaveformAsync(canvas, audioBuffer, color = '#E8A33D') {
  if (!audioBuffer) return;
  const w = canvas.width;
  // Try handing the canvas fully to the Worker first (zero main-thread
  // drawing work); only fall back to peaks-computed-then-painted-here if
  // the browser doesn't support OffscreenCanvas transfer.
  if (paintWaveformOffscreen(canvas, audioBuffer, color)) return;
  const peaks = await getPeaksCached(audioBuffer, w);
  if (!peaks) return;
  // Guard against the canvas having been resized/detached while we awaited.
  if (canvas.width !== w) return;
  paintPeaks(canvas, peaks, color);
}
