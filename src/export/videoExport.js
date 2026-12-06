// Browser-native video export. Canvas frames are encoded by MediaRecorder and
// synchronized with the rendered mixdown through one AudioContext clock.
// The output is genuine WebM (VP8/VP9 + Opus where supported), never a renamed still.

export const VIDEO_RESOLUTIONS = Object.freeze({
  '720p': [1280, 720],
  '1080p': [1920, 1080],
  'portrait-720p': [720, 1280],
  'square-1080': [1080, 1080]
});

export function resolveVideoSettings(options = {}) {
  const resolution = options.resolution || '720p';
  const [presetWidth, presetHeight] = VIDEO_RESOLUTIONS[resolution] || VIDEO_RESOLUTIONS['720p'];
  const width = Number(options.width ?? presetWidth);
  const height = Number(options.height ?? presetHeight);
  const fps = Number(options.fps ?? 30);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || height < 240 || width > 3840 || height > 3840) {
    throw new Error('Video dimensions must be whole pixels between 320 and 3840.');
  }
  if (![24, 25, 30, 50, 60].includes(fps)) throw new Error('Frame rate must be 24, 25, 30, 50, or 60 FPS.');
  const mode = ['waveform', 'timeline', 'lyrics'].includes(options.mode) ? options.mode : 'waveform';
  return { width, height, fps, mode };
}

export function activeLyricIndex(lines = [], elapsed = 0) {
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    const rawTime = lines[i]?.time;
    const time = Number(rawTime);
    if (rawTime !== null && rawTime !== undefined && Number.isFinite(time) && time >= 0 && time <= elapsed) active = i;
  }
  return active;
}

function pickVideoMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return candidates.find((type) => MediaRecorder.isTypeSupported?.(type)) || null;
}

function drawWaveformFrame(ctx, width, height, channelData, progress, options) {
  const { bg = '#14120F', wave = '#F2B441', playedWave = '#FF6A3D', title = '' } = options;
  ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
  const mid = height / 2, step = Math.max(1, Math.floor(channelData.length / width));
  const playedX = Math.floor(width * progress);
  ctx.lineWidth = Math.max(1, width / 1280);
  for (let x = 0; x < width; x++) {
    let min = 1, max = -1;
    for (let i = x * step, end = Math.min(channelData.length, (x + 1) * step); i < end; i++) {
      const value = channelData[i]; if (value < min) min = value; if (value > max) max = value;
    }
    if (max < min) { min = 0; max = 0; }
    ctx.strokeStyle = x <= playedX ? playedWave : wave;
    ctx.beginPath(); ctx.moveTo(x, mid + min * mid * 0.82); ctx.lineTo(x, mid + max * mid * 0.82); ctx.stroke();
  }
  ctx.strokeStyle = '#FFFFFF'; ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.moveTo(playedX, 0); ctx.lineTo(playedX, height); ctx.stroke(); ctx.globalAlpha = 1;
  if (title) { ctx.fillStyle = '#F5F1E8'; ctx.font = `600 ${Math.max(18, height * 0.045)}px Inter, sans-serif`; ctx.fillText(title, width * 0.025, height * 0.075); }
}

function drawTimelineFrame(ctx, width, height, tracks, duration, progress, options) {
  ctx.fillStyle = options.bg || '#14120F'; ctx.fillRect(0, 0, width, height);
  const titleSize = Math.max(18, height * 0.035), top = titleSize * 2.2;
  ctx.fillStyle = '#F5F1E8'; ctx.font = `600 ${titleSize}px Inter, sans-serif`; ctx.fillText(options.title || 'Project Timeline', width * 0.025, titleSize * 1.35);
  const rows = Math.max(1, tracks.length), rowHeight = (height - top - 20) / rows;
  tracks.forEach((track, index) => {
    const y = top + index * rowHeight;
    ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.fillRect(width * 0.025, y, width * 0.95, Math.max(2, rowHeight - 5));
    ctx.fillStyle = '#F5F1E8'; ctx.font = `${Math.max(11, titleSize * 0.62)}px Inter, sans-serif`;
    ctx.fillText(String(track.name || `Track ${index + 1}`).slice(0, 32), width * 0.03, y + Math.min(rowHeight - 7, titleSize));
    if (!track.buffer) return;
    const start = Math.max(0, Number(track.offsetSec) || 0), trimStart = Math.max(0, Number(track.trimStart) || 0);
    const trimEnd = Number.isFinite(track.trimEnd) ? track.trimEnd : track.buffer.duration;
    const clipDuration = Math.max(0, trimEnd - trimStart), x = width * 0.22 + (start / duration) * width * 0.73;
    const clipWidth = Math.max(1, (clipDuration / duration) * width * 0.73);
    ctx.fillStyle = track.color || '#E8A33D'; ctx.globalAlpha = 0.8; ctx.fillRect(x, y + titleSize * 1.1, clipWidth, Math.max(2, rowHeight * 0.48)); ctx.globalAlpha = 1;
    const data = track.buffer.getChannelData(0), sampleStep = Math.max(1, Math.floor(data.length / Math.max(1, Math.floor(clipWidth))));
    ctx.strokeStyle = '#FFF3D6'; ctx.globalAlpha = 0.7; ctx.beginPath();
    for (let px = 0; px < clipWidth; px++) {
      const sample = Math.min(data.length - 1, Math.floor(trimStart * track.buffer.sampleRate) + px * sampleStep);
      const amplitude = Math.abs(data[sample] || 0) * rowHeight * 0.2;
      ctx.moveTo(x + px, y + titleSize * 1.35 - amplitude); ctx.lineTo(x + px, y + titleSize * 1.35 + amplitude);
    }
    ctx.stroke(); ctx.globalAlpha = 1;
  });
  const cursorX = width * 0.22 + progress * width * 0.73;
  ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = Math.max(2, width / 960); ctx.beginPath(); ctx.moveTo(cursorX, top); ctx.lineTo(cursorX, height - 10); ctx.stroke();
}

function drawLyricsFrame(ctx, width, height, lines, elapsed, options) {
  ctx.fillStyle = options.bg || '#14120F'; ctx.fillRect(0, 0, width, height);
  const title = options.title || 'Lyrics';
  ctx.textAlign = 'center'; ctx.fillStyle = '#F5F1E8';
  ctx.font = `600 ${Math.max(24, height * 0.055)}px Inter, sans-serif`; ctx.fillText(title, width / 2, height * 0.18);
  const active = activeLyricIndex(lines, elapsed);
  const current = active >= 0 ? lines[active]?.text || '' : '';
  const next = active >= 0 ? (lines.slice(active + 1).find((line) => line.time !== null && line.time !== undefined && Number.isFinite(Number(line.time)) && Number(line.time) > elapsed)?.text || '') : (lines.find((line) => line.time !== null && line.time !== undefined && Number.isFinite(Number(line.time)) && Number(line.time) >= 0)?.text || '');
  ctx.font = `700 ${Math.max(28, height * 0.065)}px Inter, sans-serif`; ctx.fillStyle = '#F2B441';
  wrapCenteredText(ctx, current || '♪', width / 2, height * 0.49, width * 0.82, height * 0.085);
  ctx.font = `500 ${Math.max(20, height * 0.042)}px Inter, sans-serif`; ctx.fillStyle = 'rgba(245,241,232,.62)';
  wrapCenteredText(ctx, next, width / 2, height * 0.72, width * 0.78, height * 0.06);
  ctx.textAlign = 'start';
}

function wrapCenteredText(ctx, text, centerX, y, maxWidth, lineHeight) {
  const words = String(text).split(/\s+/); const lines = []; let line = '';
  for (const word of words) { const test = line ? `${line} ${word}` : word; if (line && ctx.measureText(test).width > maxWidth) { lines.push(line); line = word; } else line = test; }
  if (line) lines.push(line);
  const visible = lines.slice(0, 3); visible.forEach((value, index) => ctx.fillText(value, centerX - ctx.measureText(value).width / 2, y + index * lineHeight));
}

// audioBuffer is the fully rendered project mixdown. For timeline mode pass
// tracks; for lyrics mode pass the timestamped LyricsDoc lines.
export async function exportWaveformVideo(audioBuffer, audioContext, options = {}) {
  if (!audioBuffer || !Number.isFinite(audioBuffer.duration) || audioBuffer.duration <= 0) throw new Error('There is no rendered audio to include in the video.');
  const { width, height, fps, mode } = resolveVideoSettings(options);
  if (mode === 'lyrics' && !(options.lyrics || []).some((line) => line?.time !== null && line?.time !== undefined && Number.isFinite(Number(line.time)) && Number(line.time) >= 0)) {
    throw new Error('Lyrics video needs at least one timestamped lyric line. Use Lyrics Studio timing first.');
  }
  const mime = pickVideoMime();
  if (!mime) throw new Error('This browser has no supported WebM video encoder (MediaRecorder).');
  if (!audioContext?.createMediaStreamDestination) throw new Error('Audio/video capture is unavailable in this browser.');
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const canvasContext = canvas.getContext('2d');
  if (!canvasContext) throw new Error('Canvas 2D rendering is unavailable.');
  const channelData = audioBuffer.getChannelData(0), duration = audioBuffer.duration;
  const videoStream = canvas.captureStream(fps), audioDestination = audioContext.createMediaStreamDestination();
  const source = audioContext.createBufferSource(); source.buffer = audioBuffer; source.connect(audioDestination);
  const combined = new MediaStream([...videoStream.getVideoTracks(), ...audioDestination.stream.getAudioTracks()]);
  let recorder;
  try { recorder = new MediaRecorder(combined, { mimeType: mime, videoBitsPerSecond: Number(options.videoBitsPerSecond) || 6_000_000 }); }
  catch (error) { source.disconnect?.(); videoStream.getTracks().forEach((track) => track.stop()); throw new Error(`Could not initialize video encoder: ${error.message}`); }
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
  const finished = new Promise((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
    recorder.onerror = (event) => reject(event.error || new Error('Video recording failed.'));
  });
  let raf = null, settled = false;
  const startedAt = audioContext.currentTime;
  const renderFrame = (elapsed) => {
    const progress = Math.min(1, elapsed / duration);
    if (mode === 'timeline') drawTimelineFrame(canvasContext, width, height, options.tracks || [], duration, progress, options);
    else if (mode === 'lyrics') drawLyricsFrame(canvasContext, width, height, options.lyrics || [], elapsed, options);
    else drawWaveformFrame(canvasContext, width, height, channelData, progress, options);
  };
  const cleanup = () => { if (raf) cancelAnimationFrame(raf); source.disconnect?.(); combined.getTracks().forEach((track) => track.stop()); };
  const tick = () => {
    const elapsed = Math.max(0, audioContext.currentTime - startedAt);
    renderFrame(elapsed);
    if (elapsed < duration && !settled) raf = requestAnimationFrame(tick);
  };
  recorder.start(1000); renderFrame(0);
  source.onended = () => {
    if (settled) return; settled = true;
    if (raf) cancelAnimationFrame(raf); renderFrame(duration);
    recorder.stop();
  };
  source.start(); raf = requestAnimationFrame(tick);
  try { return await finished; } finally { cleanup(); }
}
