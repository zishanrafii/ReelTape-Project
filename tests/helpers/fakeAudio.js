// Minimal Web Audio fakes so real engine/mixer code can run under Node.
// Any createXxx() returns a chainable fake node; params accept assignments.
function fakeParam(v = 0) {
  return new Proxy({ value: v }, {
    get(t, k) { return k in t ? t[k] : () => t; },
    set(t, k, val) { t[k] = val; return true; }
  });
}
export function fakeNode(extra = {}) {
  const node = { connections: [], ...extra };
  return new Proxy(node, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'connect') return (dest) => { t.connections.push(dest); return dest; };
      if (k === 'disconnect') return () => {};
      if (k === 'getByteTimeDomainData') return (a) => a.fill(128);
      if (k === 'frequencyBinCount') return 512;
      if (k === 'then') return undefined;
      if (['start', 'stop', 'setPeriodicWave', 'getFloatFrequencyData', 'getFloatTimeDomainData', 'getByteFrequencyData', 'addEventListener', 'removeEventListener'].includes(k)) return () => {};
      t[k] = fakeParam(); // AudioParam-like (gain, frequency, Q, ...) or plain settable prop
      return t[k];
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}
export class FakeAudioContext {
  static instances = 0;
  constructor() {
    FakeAudioContext.instances++;
    this.state = 'suspended';
    this.sampleRate = 48000;
    this.currentTime = 0;
    this.destination = fakeNode();
    this.decoded = [];
    return new Proxy(this, {
      get(t, k) {
        if (k in t) return t[k];
        if (typeof k === 'string' && k.startsWith('create')) {
          if (k === 'createBuffer') return (ch, len, sr) => ({ numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: () => new Float32Array(len) });
          if (k === 'createMediaStreamDestination') return () => fakeNode({ stream: { fake: 'recording-stream' } });
          if (k === 'createMediaStreamSource') return (stream) => fakeNode({ mediaStream: stream });
          return () => fakeNode();
        }
        return undefined;
      }
    });
  }
  async resume() { this.state = 'running'; }
  async close() { this.state = 'closed'; }
}
export function fakeMediaDevices({ error = null } = {}) {
  const calls = [];
  return {
    calls,
    getUserMedia: async (constraints) => {
      calls.push(constraints);
      if (error) { const e = new Error(error.message || error.name); e.name = error.name; throw e; }
      return { getTracks: () => [{ stop() { this.stopped = true; } }] };
    }
  };
}
// Fake AudioBuffer (mono) with a known waveform for WAV round trips.
export function fakeAudioBuffer(samples, sampleRate = 8000) {
  const data = Float32Array.from(samples);
  return { numberOfChannels: 1, length: data.length, sampleRate, duration: data.length / sampleRate, getChannelData: () => data };
}
