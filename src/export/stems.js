import { exportMixdown } from './exportManager.js';
import { ZipWriter } from './zipWriter.js';

// Renders ONE track in isolation (its own gain/pan/trim, nobody else's) to
// a real AudioBuffer via OfflineAudioContext — this is a genuine per-track
// bounce, not the full mixdown split apart after the fact.
async function renderTrackAlone(track, sampleRate) {
  if (!track.buffer) return null;
  const durationSec = track.offsetSec + track.duration;
  const offlineCtx = new OfflineAudioContext(2, Math.max(1, Math.ceil(durationSec * sampleRate) + 1), sampleRate);
  const rendered = track.renderTrimmedBuffer(offlineCtx);
  if (!rendered) return null;
  const src = offlineCtx.createBufferSource();
  src.buffer = rendered;
  const g = offlineCtx.createGain(); g.gain.value = track.muted ? 0 : track.gain;
  const p = offlineCtx.createStereoPanner(); p.pan.value = track.pan;
  src.connect(g).connect(p).connect(offlineCtx.destination);
  src.start(track.offsetSec);
  return offlineCtx.startRendering();
}

function sanitizeName(name) {
  return (name || 'track').replace(/[^a-z0-9_\- ]/gi, '').trim().replace(/\s+/g, '_') || 'track';
}

// Exports every track to its own audio file (formatId: 'wav' | 'ogg' | 'webm' | 'aac'),
// bundled into one downloadable ZIP. Progress callback gets (doneCount, total).
export async function exportStemsZip(tracks, formatId, ctx, { onProgress } = {}) {
  const usable = tracks.filter((t) => t.buffer);
  if (!usable.length) throw new Error('No tracks with audio to export as stems.');

  const zip = new ZipWriter();
  const usedNames = new Set();
  let i = 0;
  for (const track of usable) {
    const buffer = await renderTrackAlone(track, ctx.sampleRate);
    if (!buffer) { i++; continue; }
    const blob = await exportMixdown(buffer, formatId, ctx);
    let base = sanitizeName(track.name);
    let name = `${base}.${formatId}`;
    let n = 2;
    while (usedNames.has(name)) { name = `${base}_${n}.${formatId}`; n++; }
    usedNames.add(name);
    zip.addFile(name, await blob.arrayBuffer());
    i++;
    if (onProgress) onProgress(i, usable.length);
  }
  return zip.toBlob();
}
