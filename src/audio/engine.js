import { buildEffectsChain } from './effects.js';

// AudioEngine owns the single AudioContext and the live input signal path:
// mic -> inputGain -> effects chain -> [analyser, monitor, recorder destination]
// Playback of recorded tracks is handled separately by mixer/mixer.js, which
// shares this same AudioContext.
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.inputGainNode = null;
    this.effects = null;
    this.analyser = null;
    this.monitorGain = null;
    this.recDestination = null;
    this.ready = false;
  }

  async init() {
    if (this.ready) return;
    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      }
    });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.sourceNode = this.ctx.createMediaStreamSource(this.mediaStream);
    this.inputGainNode = this.ctx.createGain();
    this.inputGainNode.gain.value = 1;

    this.effects = buildEffectsChain(this.ctx);
    this.sourceNode.connect(this.inputGainNode).connect(this.effects.input);

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.effects.output.connect(this.analyser);

    this.monitorGain = this.ctx.createGain();
    this.monitorGain.gain.value = 0; // off by default to avoid feedback
    this.effects.output.connect(this.monitorGain).connect(this.ctx.destination);

    this.recDestination = this.ctx.createMediaStreamDestination();
    this.effects.output.connect(this.recDestination);

    this.ready = true;
  }

  async resume() {
    if (this.ctx && this.ctx.state === 'suspended') await this.ctx.resume();
  }

  setInputGain(value01to2) {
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
    if (this.mediaStream) this.mediaStream.getTracks().forEach((t) => t.stop());
    if (this.ctx) this.ctx.close();
    this.ready = false;
  }
}
