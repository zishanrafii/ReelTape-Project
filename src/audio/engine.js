import { buildEffectsChain } from './effects.js';

// Microphone permission states. 'idle' = never asked (or released), the UI
// should invite the user to enable input only when they try to record.
export const MIC_STATE = Object.freeze({
  IDLE: 'idle',
  REQUESTING: 'requesting',
  GRANTED: 'granted',
  DENIED: 'denied',
  UNAVAILABLE: 'unavailable', // no device, insecure context, or API missing
  ERROR: 'error'
});

// Error thrown by requestMicrophone(). `code` maps to a MIC_STATE and the
// message is written for end users (what happened / what to do).
export class MicrophoneError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'MicrophoneError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

// Translates a getUserMedia failure into a user-facing MicrophoneError.
export function describeMicrophoneFailure(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return new MicrophoneError(MIC_STATE.DENIED,
      'Microphone access was blocked. Allow the microphone in your browser\'s site settings, then try again. Playback, MIDI and your projects still work.', err);
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return new MicrophoneError(MIC_STATE.UNAVAILABLE,
      'No microphone was found. Connect one and try again. Playback, MIDI and your projects still work.', err);
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return new MicrophoneError(MIC_STATE.ERROR,
      'The microphone is in use by another app or could not be started. Close other apps using it and try again.', err);
  }
  return new MicrophoneError(MIC_STATE.ERROR,
    `The microphone could not be started${err && err.message ? ` (${err.message})` : ''}. Try again.`, err);
}

// AudioEngine owns the single AudioContext and the live input signal path:
//   mic (optional) -> inputGain -> effects chain -> [analyser, monitor, recorder destination]
//
// Initialization is split in two on purpose:
//   initContext()       - AudioContext + effects chain + analyser + recorder
//                         destination. No permission needed; playback, MIDI
//                         and project loading all depend only on this.
//   requestMicrophone() - getUserMedia + connect the mic into the chain.
//                         Only called when a feature really needs live input.
//
// Playback of recorded tracks is handled separately by mixer/mixer.js, which
// shares this same AudioContext.
export class AudioEngine {
  // `deps` exists so tests can inject fakes; production uses browser globals.
  constructor(deps = {}) {
    this._deps = deps;
    this.ctx = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.inputGainNode = null;
    this.effects = null;
    this.analyser = null;
    this.monitorGain = null;
    this.recDestination = null;
    this.ready = false; // AudioContext + chain exist (mic NOT required)
    this.micState = MIC_STATE.IDLE;
    this.micError = null;
    this._micPromise = null;
    this._inputGainValue = 1;
    this.onMicStateChange = null; // callback(state, error|null)
  }

  get micReady() { return this.micState === MIC_STATE.GRANTED && !!this.sourceNode; }

  _ContextCtor() {
    if (this._deps.AudioContextCtor) return this._deps.AudioContextCtor;
    return (typeof window !== 'undefined') ? (window.AudioContext || window.webkitAudioContext) : undefined;
  }
  _mediaDevices() {
    if ('mediaDevices' in this._deps) return this._deps.mediaDevices;
    return (typeof navigator !== 'undefined') ? navigator.mediaDevices : undefined;
  }
  _setMicState(state, err = null) {
    this.micState = state;
    this.micError = err;
    if (this.onMicStateChange) {
      try { this.onMicStateChange(state, err); } catch (e) { console.error('onMicStateChange failed', e); }
    }
  }

  // Synchronous on purpose: it stays inside the user gesture that triggered it.
  initContext() {
    if (this.ready) return this.ctx;
    const Ctor = this._ContextCtor();
    if (!Ctor) throw new Error('Web Audio is not supported in this browser.');
    this.ctx = new Ctor();

    this.inputGainNode = this.ctx.createGain();
    this.inputGainNode.gain.value = this._inputGainValue;

    this.effects = (this._deps.buildEffectsChain || buildEffectsChain)(this.ctx);
    this.inputGainNode.connect(this.effects.input);

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.effects.output.connect(this.analyser);

    this.monitorGain = this.ctx.createGain();
    this.monitorGain.gain.value = 0; // off by default to avoid feedback
    this.effects.output.connect(this.monitorGain).connect(this.ctx.destination);

    this.recDestination = this.ctx.createMediaStreamDestination();
    this.effects.output.connect(this.recDestination);

    this.ready = true;
    return this.ctx;
  }

  // Requests the microphone (browser permission prompt) and patches it into
  // the input chain. Safe to call repeatedly: concurrent calls share one
  // prompt, a granted mic is reused, and a denied/failed request can be retried.
  async requestMicrophone() {
    if (!this.ready) this.initContext();
    if (this.micReady) return this.mediaStream;
    if (this._micPromise) return this._micPromise;

    const devices = this._mediaDevices();
    if (!devices || typeof devices.getUserMedia !== 'function') {
      const err = new MicrophoneError(MIC_STATE.UNAVAILABLE,
        'This browser cannot access a microphone here (it needs a secure https:// or localhost page). Playback, MIDI and your projects still work.');
      this._setMicState(MIC_STATE.UNAVAILABLE, err);
      throw err;
    }

    this._setMicState(MIC_STATE.REQUESTING);
    this._micPromise = (async () => {
      try {
        const stream = await devices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });
        this.mediaStream = stream;
        this.sourceNode = this.ctx.createMediaStreamSource(stream);
        this.sourceNode.connect(this.inputGainNode);
        this._setMicState(MIC_STATE.GRANTED);
        return stream;
      } catch (e) {
        const err = e instanceof MicrophoneError ? e : describeMicrophoneFailure(e);
        this._setMicState(err.code, err);
        throw err;
      } finally {
        this._micPromise = null;
      }
    })();
    return this._micPromise;
  }

  // Stops the microphone but keeps the audio engine (playback/MIDI) running.
  releaseMicrophone() {
    if (this.sourceNode) { try { this.sourceNode.disconnect(); } catch (_) { /* already disconnected */ } }
    if (this.mediaStream) this.mediaStream.getTracks().forEach((t) => t.stop());
    this.sourceNode = null;
    this.mediaStream = null;
    this._setMicState(MIC_STATE.IDLE);
  }

  async resume() {
    if (this.ctx && this.ctx.state === 'suspended') await this.ctx.resume();
  }

  setInputGain(value01to2) {
    this._inputGainValue = value01to2; // remembered so it applies if set before init
    if (this.inputGainNode) this.inputGainNode.gain.value = value01to2;
  }

  setMonitoring(on) {
    if (this.monitorGain) this.monitorGain.gain.value = on ? 1 : 0;
  }

  getRecordingStream() {
    return this.recDestination ? this.recDestination.stream : null;
  }

  // Returns instantaneous peak (0-1) from the live analyser, used by the VU meter.
  getLivePeak() {
    if (!this.analyser) return 0;
    const buf = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(buf);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] / 128 - 1));
    return peak;
  }

  getWaveformData() {
    if (!this.analyser) return null;
    const buf = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(buf);
    return buf;
  }

  teardown() {
    this.releaseMicrophone();
    if (this.ctx) this.ctx.close();
    this.ready = false;
  }
}
