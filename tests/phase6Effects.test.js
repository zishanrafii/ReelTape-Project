import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EFFECT_REGISTRY, createEffect, hasEffectType } from '../src/effects/index.js';
import { Mixer } from '../src/mixer/mixer.js';
import { Track } from '../src/mixer/track.js';
import { FakeAudioContext, fakeAudioBuffer, fakeNode } from './helpers/fakeAudio.js';

class FakeWorkletNode {
  static instances = [];
  constructor(ctx, name, options = {}) {
    this.context = ctx; this.name = name; this.options = options;
    FakeWorkletNode.instances.push(this);
    this.connections = []; this.parameters = new Map();
    const descriptors = name === 'sidechain-compressor-processor'
      ? { thresholdDb: -24, ratio: 6, attack: .003, release: .18, makeupDb: 0 }
      : name === 'expander-processor'
        ? { thresholdDb: -42, ratio: 2, attack: .008, release: .18, rangeDb: 36 }
        : { thresholdDb: -50, attack: .005, release: .15, range: 1 };
    Object.entries(descriptors).forEach(([key, value]) => this.parameters.set(key, { value }));
  }
  connect(destination) { this.connections.push(destination); return destination; }
  disconnect() { this.connections = []; }
}

test('Phase 6 effects registry exposes reverb, delay, expander and sidechain compressor', () => {
  for (const type of ['reverb', 'delay', 'expander', 'sidechainCompressor']) assert.equal(hasEffectType(type), true);
  assert.equal(EFFECT_REGISTRY.reverb.category, 'Time');
  assert.equal(EFFECT_REGISTRY.sidechainCompressor.category, 'Dynamics');
});

test('reverb and delay create editable, preset-capable effect chains', async () => {
  const ctx = new FakeAudioContext();
  const reverb = await createEffect(ctx, 'reverb');
  reverb.setParams({ decay: 3.2, damping: 7200, mix: 35 });
  assert.equal(reverb.getParams().decay, 3.2);
  assert.equal(reverb.getParams().mix, 35);
  assert.ok(reverb.input && reverb.output);
  assert.ok(reverb.presets.hall);

  const delay = await createEffect(ctx, 'delay');
  delay.setParams({ time: 420, feedback: 44, tone: 6000, mix: 30 });
  assert.equal(delay.getParams().time, 420);
  assert.equal(delay.getParams().feedback, 44);
  assert.ok(delay.presets.ambient);
});

test('expander and external sidechain effects load their worklet processors', async () => {
  const previous = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = FakeWorkletNode;
  try {
    const ctx = new FakeAudioContext();
    const modules = [];
    ctx.audioWorklet = { addModule: async (url) => modules.push(url) };
    const expander = await createEffect(ctx, 'expander');
    expander.setParam('ratio', 3);
    assert.equal(expander.getParams().ratio, 3);
    const sidechain = await createEffect(ctx, 'sidechainCompressor');
    sidechain.setParam('thresholdDb', -30);
    assert.equal(sidechain.getParams().thresholdDb, -30);
    assert.ok(sidechain.sidechainInput);
    assert.equal(modules.length, 1, 'worklet module is loaded once per AudioContext');
  } finally { globalThis.AudioWorkletNode = previous; }
});

test('Mixer connects the selected source track to sidechain compressor key input', async () => {
  const previous = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = FakeWorkletNode;
  try {
    const ctx = new FakeAudioContext();
    ctx.audioWorklet = { addModule: async () => {} };
    const mixer = new Mixer(ctx);
    const kick = new Track({ name: 'Kick', buffer: fakeAudioBuffer(new Float32Array(4800).fill(.2), 48000) });
    const bass = new Track({ name: 'Bass', buffer: fakeAudioBuffer(new Float32Array(4800).fill(.1), 48000) });
    bass.inserts = [{ type: 'sidechainCompressor', params: { thresholdDb: -24, ratio: 6, attack: 3, release: 180, makeupDb: 0 }, bypassed: false, sidechainTrackId: kick.id }];
    mixer.addTrack(kick); mixer.addTrack(bass);
    await mixer.playFrom(0);
    const kickLive = mixer._activeSources.find((entry) => entry.track.id === kick.id);
    const bassFx = mixer.getTrackInsertInstances(bass.id)[0];
    assert.ok(kickLive.inputGainNode.connections.includes(bassFx.sidechainInput));
    mixer.stop();
  } finally { globalThis.AudioWorkletNode = previous; }
});


test('sidechain source selection survives Track serialization and connects in offline mixdown', async () => {
  const previousWorklet = globalThis.AudioWorkletNode;
  const previousOffline = globalThis.OfflineAudioContext;
  globalThis.AudioWorkletNode = FakeWorkletNode;
  class TrackedOfflineContext extends FakeAudioContext {
    constructor(channels, length, sampleRate) {
      super(); this.sampleRate = sampleRate; this.length = length; this.createdGains = [];
      this.audioWorklet = { addModule: async () => {} };
      TrackedOfflineContext.last = this;
    }
    createGain() {
      const node = fakeNode({
        connect(destination, output = 0, input = 0) { this.connections.push({ destination, output, input }); return destination; },
        disconnect() {}
      });
      this.createdGains.push(node);
      return node;
    }
    startRendering() { return Promise.resolve({ rendered: true }); }
  }
  globalThis.OfflineAudioContext = TrackedOfflineContext;
  try {
    const ctx = new FakeAudioContext(); ctx.audioWorklet = { addModule: async () => {} };
    const mixer = new Mixer(ctx);
    const kick = new Track({ name: 'Kick', buffer: fakeAudioBuffer(new Float32Array(4800).fill(.2), 48000) });
    const bass = new Track({ name: 'Bass', buffer: fakeAudioBuffer(new Float32Array(4800).fill(.1), 48000) });
    bass.inserts = [{ type: 'sidechainCompressor', params: {}, bypassed: false, sidechainTrackId: kick.id }];
    assert.equal(bass.toJSON().inserts[0].sidechainTrackId, kick.id);
    mixer.addTrack(kick); mixer.addTrack(bass);
    FakeWorkletNode.instances.length = 0;
    await mixer.renderMixdown();
    const keyNode = FakeWorkletNode.instances.find((node) => node.name === 'sidechain-compressor-processor');
    assert.ok(keyNode);
    const keyConnection = TrackedOfflineContext.last.createdGains
      .flatMap((node) => node.connections.map((connection) => ({ node, ...connection })))
      .find((connection) => connection.destination === keyNode && connection.input === 1);
    assert.ok(keyConnection, 'offline input-trim node is connected to AudioWorklet input 1');
  } finally {
    globalThis.AudioWorkletNode = previousWorklet;
    globalThis.OfflineAudioContext = previousOffline;
  }
});
