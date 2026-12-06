import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBufferClipping, getAudioLatencyInfo, estimateSessionLoad, compareAudioBuffers } from '../src/mixer/reliability.js';
import { buildEffectChain } from '../src/effects/index.js';

function buffer(channels, sampleRate = 48000) {
  const data = channels.map((values) => Float32Array.from(values));
  return { numberOfChannels: data.length, length: data[0]?.length || 0, sampleRate, getChannelData: (i) => data[i] };
}

test('clipping analyzer counts clipped samples and frames without modifying audio', () => {
  const source = buffer([[0, 0.5, 1, -1], [0, 0.2, 0.3, 0]]);
  const result = analyzeBufferClipping(source);
  assert.equal(result.clipping, true);
  assert.equal(result.clippedSamples, 2);
  assert.equal(result.clippedFrames, 2);
  assert.equal(result.peak, 1);
  assert.equal(source.getChannelData(0)[2], 1);
});

test('clipping analyzer handles clean and silent buffers', () => {
  assert.equal(analyzeBufferClipping(buffer([[0, 0.2], [0, -0.3]])).clipping, false);
  assert.equal(analyzeBufferClipping(buffer([[0, 0], [0, 0]])).peakDb, -Infinity);
  assert.throws(() => analyzeBufferClipping(null), /AudioBuffer/);
});

test('latency report gracefully handles supported and unsupported context fields', () => {
  const report = getAudioLatencyInfo({ sampleRate: 48000, baseLatency: 0.01, outputLatency: 0.02, state: 'running' });
  assert.equal(report.latencyMs, 30);
  assert.equal(report.supported, true);
  assert.equal(getAudioLatencyInfo({ sampleRate: 44100 }).supported, false);
});

test('session load estimates active tracks, inserts, graph nodes and severity', () => {
  const report = estimateSessionLoad({ tracks: [
    { buffer: {}, muted: false, duration: 10, inserts: [{ type: 'eq' }, { type: 'reverb', bypassed: true }] },
    { buffer: {}, muted: true, duration: 20, inserts: [] }
  ], buses: [{ muted: false, inserts: [{ type: 'compressor' }] }] });
  assert.equal(report.activeTracks, 1);
  assert.equal(report.activeInsertCount, 2);
  assert.equal(report.durationSeconds, 20);
  assert.equal(report.level, 'normal');
});

test('export consistency compares format and sample differences deterministically', () => {
  const a = buffer([[0, 0.2, 0.4], [0, 0.1, 0.3]]);
  const b = buffer([[0, 0.2, 0.4], [0, 0.1, 0.3]]);
  assert.equal(compareAudioBuffers(a, b).consistent, true);
  const c = buffer([[0, 0.2, 0.41], [0, 0.1, 0.3]]);
  assert.equal(compareAudioBuffers(a, c).differingSamples, 1);
  assert.equal(compareAudioBuffers(a, buffer([[0, 0], [0, 0]])).reason, 'format-mismatch');
});

test('bypassed inserts are not instantiated and retain descriptor index alignment', async () => {
  let created = 0;
  class FakeNode { constructor() { this.gain = { value: 1, setTargetAtTime() {} }; } connect() { return this; } }
  class FakeContext {
    createGain() { created++; return new FakeNode(); }
    createBiquadFilter() { created++; const n = new FakeNode(); n.frequency = { value: 0, setTargetAtTime() {} }; n.Q = { value: 0, setTargetAtTime() {} }; n.gain = { value: 0, setTargetAtTime() {} }; return n; }
  }
  const chain = await buildEffectChain(new FakeContext(), [{ type: 'parametricEq', bypassed: true }, { type: 'unknownEffect' }]);
  assert.deepEqual(chain.instances, [null, null]);
  assert.equal(chain.skipped.length, 1);
  assert.equal(chain.skipped[0].reason, 'missing');
  assert.equal(chain.input, null);
  assert.equal(created, 0);
});

test('large-session estimator raises a high-load warning without allocating audio nodes', () => {
  const tracks = Array.from({ length: 70 }, (_, index) => ({ buffer: {}, muted: false, offsetSec: 0, duration: 180, inserts: index < 20 ? Array.from({ length: 4 }, () => ({ type: 'eq' })) : [] }));
  const report = estimateSessionLoad({ tracks, buses: [] });
  assert.equal(report.activeTracks, 70);
  assert.equal(report.level, 'high');
  assert.ok(report.estimatedGraphNodes > 700);
});

test('Mixer exposes latency, session-load and source-clipping diagnostics', async () => {
  const { Mixer } = await import('../src/mixer/mixer.js');
  const { Track } = await import('../src/mixer/track.js');
  const ctx = { sampleRate: 48000, baseLatency: 0.005, outputLatency: 0.01, state: 'running', createGain() { return { connect() {} }; }, createChannelSplitter() { return { connect() {} }; }, createAnalyser() { return { set fftSize(v) {}, getFloatTimeDomainData() {} }; }, destination: {} };
  const mixer = new Mixer(ctx);
  const track = new Track({ buffer: buffer([[0, 1], [0, 0.1]]) });
  mixer.addTrack(track);
  assert.equal(mixer.getLatencyInfo().latencyMs, 15);
  assert.equal(mixer.getSessionLoad().activeTracks, 1);
  assert.equal(mixer.analyzeTrackClipping(track.id).clipping, true);
  assert.equal(mixer.analyzeTrackClipping('missing'), null);
});
