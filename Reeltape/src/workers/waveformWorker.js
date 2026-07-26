// Phase 10 — Performance: waveform work moved off the main thread, two
// ways depending on browser support:
//  - 'paint': the caller transferred an OffscreenCanvas here (via
//    canvas.transferControlToOffscreen()); we compute peaks *and* draw
//    directly to it, so the main thread does zero waveform-drawing work.
//  - 'peaks' (default, back-compat): just the numeric min/max scan; the
//    caller paints the result on the regular 2D canvas itself. Used when
//    OffscreenCanvas isn't available.
function computePeaks(channelData, width) {
  const len = channelData.length;
  const w = Math.max(1, width | 0);
  const step = Math.max(1, Math.ceil(len / w));
  const mins = new Float32Array(w);
  const maxs = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const start = x * step;
    if (start >= len) { mins[x] = 0; maxs[x] = 0; continue; }
    const end = Math.min(len, start + step);
    let min = 1, max = -1;
    for (let i = start; i < end; i++) {
      const v = channelData[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    mins[x] = min; maxs[x] = max;
  }
  return { mins, maxs };
}

self.onmessage = (e) => {
  const msg = e.data;

  if (msg.type === 'paint') {
    const { offscreen, channelData, width, height, color } = msg;
    const { mins, maxs } = computePeaks(channelData, width);
    const ctx = offscreen.getContext('2d');
    const mid = height / 2;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = color;
    for (let x = 0; x < mins.length && x < width; x++) {
      const min = mins[x], max = maxs[x];
      ctx.fillRect(x, mid + min * mid, 1, Math.max(1, (max - min) * mid));
    }
    return; // fire-and-forget — nothing for the main thread to await
  }

  // Default / 'peaks': numeric-only, caller does the drawing.
  const { id, channelData, width } = msg;
  const { mins, maxs } = computePeaks(channelData, width);
  self.postMessage({ id, mins, maxs }, [mins.buffer, maxs.buffer]);
};
