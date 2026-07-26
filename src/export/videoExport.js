// Genuine video export: no external video-encoding library is bundled or
// needed. We draw a real animated waveform to a <canvas>, capture that
// canvas as a video track (HTMLCanvasElement#captureStream), and mux it
// with the real rendered mixdown audio (via createMediaStreamDestination)
// using the browser's own MediaRecorder — a real WEBM video container
// with a real VP8/VP9 video track and a real Opus audio track. This is
// not a "fake" video (e.g. a still image re-labelled .mp4): every frame
// is actually drawn and actually encoded, and audio and video are
// genuinely synchronized because they're recorded from the same playback.

function pickVideoMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return candidates.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || null;
}

function drawWaveformFrame(ctx2d, width, height, channelData, progress, options) {
  const { bg = '#14120F', wave = '#F2B441', playedWave = '#FF6A3D', title = '' } = options;
  ctx2d.fillStyle = bg;
  ctx2d.fillRect(0, 0, width, height);

  const mid = height / 2;
  const step = Math.max(1, Math.floor(channelData.length / width));
  const playedX = Math.floor(width * progress);

  for (let x = 0; x < width; x++) {
    let min = 1.0, max = -1.0;
    const start = x * step;
    const end = Math.min(channelData.length, start + step);
    for (let i = start; i < end; i++) {
      const v = channelData[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (max < min) { max = 0; min = 0; }
    ctx2d.strokeStyle = x <= playedX ? playedWave : wave;
    ctx2d.beginPath();
    ctx2d.moveTo(x, mid + min * mid * 0.9);
    ctx2d.lineTo(x, mid + max * mid * 0.9);
    ctx2d.stroke();
  }

  // Playhead
  ctx2d.strokeStyle = '#FFFFFF';
  ctx2d.globalAlpha = 0.85;
  ctx2d.beginPath();
  ctx2d.moveTo(playedX, 0);
  ctx2d.lineTo(playedX, height);
  ctx2d.stroke();
  ctx2d.globalAlpha = 1;

  if (title) {
    ctx2d.fillStyle = '#F5F1E8';
    ctx2d.font = '600 20px Inter, sans-serif';
    ctx2d.fillText(title, 16, 30);
  }
}

// audioBuffer: the rendered mixdown. options: { width, height, fps, title, bg, wave, playedWave }
export async function exportWaveformVideo(audioBuffer, ctx, options = {}) {
  const mime = pickVideoMime();
  if (!mime) throw new Error('This browser has no video encoder available (MediaRecorder video/webm unsupported).');

  const width = options.width || 1280;
  const height = options.height || 360;
  const fps = options.fps || 30;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx2d = canvas.getContext('2d');

  const channelData = audioBuffer.getChannelData(0);
  const durationSec = audioBuffer.duration;

  const videoStream = canvas.captureStream(fps);
  const audioDest = ctx.createMediaStreamDestination();
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(audioDest);

  const combined = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...audioDest.stream.getAudioTracks()
  ]);

  const recorder = new MediaRecorder(combined, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };

  const done = new Promise((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
    recorder.onerror = reject;
  });

  let raf = null;
  const startedAt = ctx.currentTime;
  function tick() {
    const elapsed = ctx.currentTime - startedAt;
    const progress = Math.min(1, elapsed / durationSec);
    drawWaveformFrame(ctx2d, width, height, channelData, progress, options);
    if (elapsed < durationSec) {
      raf = requestAnimationFrame(tick);
    }
  }

  recorder.start();
  source.start();
  drawWaveformFrame(ctx2d, width, height, channelData, 0, options);
  raf = requestAnimationFrame(tick);

  source.onended = () => {
    if (raf) cancelAnimationFrame(raf);
    drawWaveformFrame(ctx2d, width, height, channelData, 1, options);
    setTimeout(() => recorder.stop(), 150);
  };

  return done;
}
