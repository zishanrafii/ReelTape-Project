import { makeId } from '../utils/id.js';

// Wraps MediaRecorder to produce one "take" (a Blob) per record session.
// Multi-track layering is handled by the caller: each take becomes its own
// Track in the mixer, rather than this class trying to know about tracks.
export class TakeRecorder {
  constructor(stream) {
    this.stream = stream;
    this.mediaRecorder = null;
    this.chunks = [];
    this.recording = false;
    this.paused = false;
    this.startTime = 0;
    this.elapsedBeforePause = 0;
    this._mimeType = pickSupportedMimeType();
  }

  start() {
    this.chunks = [];
    this.mediaRecorder = new MediaRecorder(this.stream, this._mimeType ? { mimeType: this._mimeType } : undefined);
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.chunks.push(e.data);
    };
    const done = new Promise((resolve) => {
      this.mediaRecorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: this._mimeType || 'audio/webm' });
        resolve(blob);
      };
    });
    this.mediaRecorder.start();
    this.recording = true;
    this.paused = false;
    this.elapsedBeforePause = 0;
    this.startTime = Date.now();
    this._donePromise = done;
  }

  pause() {
    if (!this.recording || this.paused) return;
    this.mediaRecorder.pause();
    this.paused = true;
    this.elapsedBeforePause += (Date.now() - this.startTime) / 1000;
  }

  resume() {
    if (!this.recording || !this.paused) return;
    this.mediaRecorder.resume();
    this.paused = false;
    this.startTime = Date.now();
  }

  elapsedSeconds() {
    if (!this.recording) return 0;
    return this.paused
      ? this.elapsedBeforePause
      : this.elapsedBeforePause + (Date.now() - this.startTime) / 1000;
  }

  async stop() {
    if (!this.recording) return null;
    this.mediaRecorder.stop();
    this.recording = false;
    this.paused = false;
    const blob = await this._donePromise;
    return { id: makeId('take'), blob, mimeType: this._mimeType || 'audio/webm', durationHint: this.elapsedSeconds() };
  }
}

function pickSupportedMimeType() {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ];
  if (typeof MediaRecorder === 'undefined') return null;
  return candidates.find((type) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(type)) || null;
}
