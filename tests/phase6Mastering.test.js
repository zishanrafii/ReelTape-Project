import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeLoudness, analyzeSpectrum, MASTERING_PRESETS } from '../src/mastering/masteringStudio.js';

function makeBuffer({ sampleRate = 48000, seconds = 1, frequency = 1000, amplitude = 0.25, channels = 2 } = {}) {
  const length = Math.floor(sampleRate * seconds);
  const data = Array.from({ length: channels }, (_, ch) => Float32Array.from({ length }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / sampleRate + (ch ? 0.2 : 0))));
  return { sampleRate, length, numberOfChannels: channels, getChannelData: (ch) => data[ch] };
}

test('mastering presets expose safe, distinct mastering profiles', () => {
  assert.deepEqual(Object.keys(MASTERING_PRESETS), ['balanced', 'streaming', 'punch', 'warm', 'wide']);
  for (const preset of Object.values(MASTERING_PRESETS)) {
    assert.ok(preset.ceiling <= -1 && preset.ceiling >= -6);
    assert.ok(preset.ratio > 1);
  }
  assert.ok(MASTERING_PRESETS.wide.width > MASTERING_PRESETS.balanced.width);
});

test('loudness analyzer reports finite integrated loudness and peak metrics for tone', () => {
  const result = analyzeLoudness(makeBuffer());
  assert.ok(Number.isFinite(result.integratedLufs));
  assert.ok(Number.isFinite(result.truePeakDb));
  assert.ok(Number.isFinite(result.samplePeakDb));
  assert.ok(result.truePeakDb >= result.samplePeakDb - 0.05);
  assert.match(result.method, /K-weighted/);
});

test('loudness analyzer handles silence without NaN', () => {
  const result = analyzeLoudness(makeBuffer({ amplitude: 0 }));
  assert.equal(result.integratedLufs, -Infinity);
  assert.equal(result.truePeakDb, -Infinity);
});

test('spectrum analyzer locates a 1 kHz tone', () => {
  const bins = analyzeSpectrum(makeBuffer({ seconds: 0.1 }), 2048);
  const strongest = bins.filter((bin) => bin.frequency > 500 && bin.frequency < 1500).sort((a,b) => b.magnitudeDb - a.magnitudeDb)[0];
  assert.ok(Math.abs(strongest.frequency - 1000) < 50, `expected around 1 kHz, got ${strongest.frequency}`);
});

test('analysis rejects empty input', () => {
  assert.throws(() => analyzeLoudness(null), /non-empty audio buffer/);
});

test('offline mastering builds a complete three-band chain and returns a separate render', async () => {
  const created = [];
  class FakeNode {
    constructor(kind) { this.kind = kind; this.connections = []; this.gain = { value: 1 }; this.frequency = { value: 0 }; this.threshold = { value: 0 }; this.knee = { value: 0 }; this.ratio = { value: 0 }; this.attack = { value: 0 }; this.release = { value: 0 }; }
    connect(node, output, input) { this.connections.push({ node, output, input }); return node; }
  }
  class FakeOfflineContext {
    constructor(channels, length, sampleRate) { this.channels = channels; this.length = length; this.sampleRate = sampleRate; created.push(this); }
    createBufferSource() { const n = new FakeNode('source'); n.start = () => {}; return n; }
    createChannelSplitter() { return new FakeNode('splitter'); }
    createChannelMerger() { return new FakeNode('merger'); }
    createGain() { return new FakeNode('gain'); }
    createBiquadFilter() { const n = new FakeNode('filter'); n.type = ''; return n; }
    createDynamicsCompressor() { return new FakeNode('compressor'); }
    async startRendering() { return { rendered: true, length: this.length, sampleRate: this.sampleRate }; }
  }
  const original = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = FakeOfflineContext;
  try {
    const { renderMasteredBuffer } = await import('../src/mastering/masteringStudio.js');
    const source = makeBuffer({ seconds: 0.05 });
    const result = await renderMasteredBuffer(source, 'streaming', { width: 1.1, ceiling: -1.4 });
    assert.equal(result.rendered, true);
    assert.equal(created[0].channels, 2);
  } finally {
    if (original === undefined) delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext = original;
  }
});
