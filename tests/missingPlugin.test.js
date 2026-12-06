// Phase 3 / Prompt 02, Task 4: a missing/disabled plugin (unknown effect type) must not crash
// playback or offline rendering, must not alter the project's inserts, and must produce a warning.
// Runs the REAL buildEffectChain and the REAL Mixer (live + offline paths) on the fake Web Audio context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEffectChain, createEffect, hasEffectType, EFFECT_REGISTRY } from '../src/effects/index.js';
import { describeSkippedEffects } from '../src/effects/skipMessages.js';
import { Mixer } from '../src/mixer/mixer.js';
import { Track } from '../src/mixer/track.js';
import { Bus } from '../src/mixer/bus.js';
import { FakeAudioContext, fakeAudioBuffer, fakeNode } from './helpers/fakeAudio.js';

// Counts how many EQ filters get built so we can prove the REAL effects around a missing one still ran.
class CountingCtx extends FakeAudioContext {
  constructor() { super(); this.biquads = 0; }
  createBiquadFilter() { this.biquads++; return fakeNode(); }
}
// Offline context stand-in (Node has no OfflineAudioContext). startRendering resolves to a marker.
class FakeOfflineCtx extends CountingCtx {
  constructor(ch, length, sampleRate) { super(); this.sampleRate = sampleRate; this.length = length; FakeOfflineCtx.last = this; }
  startRendering() { return Promise.resolve({ rendered: true, ctx: this }); }
}
globalThis.OfflineAudioContext = FakeOfflineCtx;

const buf = () => fakeAudioBuffer(new Float32Array(48000).fill(0.1), 48000);
function mixerWith(inserts, { busInserts } = {}) {
  const ctx = new CountingCtx();
  const mixer = new Mixer(ctx);
  const track = new Track({ name: 'Vocals', buffer: buf() });
  track.inserts = inserts;
  mixer.addTrack(track);
  if (busInserts) { const bus = new Bus({ name: 'Drum bus' }); bus.inserts = busInserts; mixer.buses.push(bus); }
  return { ctx, mixer, track };
}
const EQ = () => ({ type: 'parametricEq', params: {}, bypassed: false });
const MISSING = () => ({ type: 'someDisabledPlugin', params: { depth: 42 }, bypassed: true });

test('registry lookup is own-property only (inherited Object members are not effects)', () => {
  assert.equal(hasEffectType('parametricEq'), true);
  for (const bad of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf', '', undefined, null, 7, {}]) {
    assert.equal(hasEffectType(bad), false, `${String(bad)} must not resolve`);
  }
  assert.ok(EFFECT_REGISTRY.constructor, 'sanity: the inherited member really is truthy, which is what used to slip through');
});

test('createEffect still throws a clear error for direct callers', async () => {
  await assert.rejects(() => createEffect(new FakeAudioContext(), 'nope'), /Unknown effect type: nope/);
  await assert.rejects(() => createEffect(new FakeAudioContext(), 'constructor'), /Unknown effect type: constructor/);
});

test('buildEffectChain skips unavailable effects, builds the rest, keeps indexes aligned', async () => {
  const ctx = new CountingCtx();
  const descs = [MISSING(), EQ(), { type: 'toString' }, EQ()];
  const chain = await buildEffectChain(ctx, descs);
  assert.equal(chain.instances.length, 4, 'index-aligned with descriptors (the FX rack addresses live effects by index)');
  assert.deepEqual(chain.instances.map((i) => i === null), [true, false, true, false]);
  assert.deepEqual(chain.skipped.map((s) => [s.index, s.type, s.reason]), [[0, 'someDisabledPlugin', 'missing'], [2, 'toString', 'missing']]);
  assert.ok(chain.input && chain.output, 'the two real effects are still chained');
  assert.ok(ctx.biquads > 0, 'real effects were actually built');
  // descriptors are untouched
  assert.deepEqual(descs[0], MISSING()); assert.equal(descs.length, 4);
});

test('a chain made ONLY of missing effects is a clean pass-through', async () => {
  const chain = await buildEffectChain(new CountingCtx(), [MISSING(), { type: 'constructor' }]);
  assert.equal(chain.input, null); assert.equal(chain.output, null);
  assert.equal(chain.skipped.length, 2);
});

test('an effect that fails to start is skipped (not fatal) and reported as failed', async () => {
  EFFECT_REGISTRY.brokenTestPlugin = { label: 'Broken', category: 'Test', paramSchema: [], create() { throw new Error('worklet failed to load'); } };
  try {
    const chain = await buildEffectChain(new CountingCtx(), [{ type: 'brokenTestPlugin' }, EQ()]);
    assert.equal(chain.skipped[0].reason, 'failed');
    assert.match(chain.skipped[0].message, /worklet failed to load/);
    assert.ok(chain.instances[1]);
  } finally { delete EFFECT_REGISTRY.brokenTestPlugin; }
});

test('PLAYBACK: a track with a missing plugin effect still plays; warning raised; project data untouched', async () => {
  const inserts = [EQ(), MISSING()];
  const before = JSON.stringify(inserts);
  const { mixer, track } = mixerWith(inserts);
  const warned = [];
  mixer.onEffectsSkipped = (skipped, phase) => warned.push({ skipped, phase });
  await mixer.playFrom(0);                       // used to reject with "Unknown effect type"
  assert.equal(mixer.isPlaying, true);
  assert.equal(mixer._activeSources.length, 1, 'the track is actually playing');
  assert.equal(warned.length, 1); assert.equal(warned[0].phase, 'play');
  assert.deepEqual(warned[0].skipped.map((s) => [s.type, s.ownerKind, s.ownerName]), [['someDisabledPlugin', 'track', 'Vocals']]);
  assert.equal(JSON.stringify(track.inserts), before, 'insert type, params and bypass state are preserved exactly');
  assert.equal(JSON.stringify(track.toJSON().inserts), before, 'and they are still what gets saved');
  assert.ok(mixer.getTrackInsertInstances(track.id)[0], 'live instances stay index-aligned: EQ at 0');
  assert.equal(mixer.getTrackInsertInstances(track.id)[1], null, 'placeholder at the missing effect');
  mixer.stop();
});

test('PLAYBACK: a missing effect on a BUS is also tolerated', async () => {
  const { mixer } = mixerWith([], { busInserts: [MISSING()] });
  const warned = [];
  mixer.onEffectsSkipped = (s) => warned.push(...s);
  await mixer.playFrom(0);
  assert.deepEqual(warned.map((s) => [s.ownerKind, s.type]), [['bus', 'someDisabledPlugin']]);
  mixer.stop();
});

test('OFFLINE RENDER: a missing plugin effect does not break mixdown/export; real effects still render', async () => {
  const { mixer, track } = mixerWith([MISSING(), EQ()], { busInserts: [{ type: 'constructor' }] });
  const warned = [];
  mixer.onEffectsSkipped = (skipped, phase) => warned.push({ skipped, phase });
  const result = await mixer.renderMixdown();    // used to reject
  assert.equal(result.rendered, true);
  assert.ok(FakeOfflineCtx.last.biquads > 0, 'the real EQ was built in the offline graph');
  assert.equal(warned.length, 1); assert.equal(warned[0].phase, 'render');
  assert.deepEqual(warned[0].skipped.map((s) => s.type).sort(), ['constructor', 'someDisabledPlugin']);
  assert.equal(track.inserts.length, 2, 'inserts preserved');
});

test('no listener attached: nothing throws (falls back to console.warn)', async () => {
  const { mixer } = mixerWith([MISSING()]);
  const orig = console.warn; const lines = []; console.warn = (...a) => lines.push(a.join(' '));
  try { await mixer.playFrom(0); await mixer.renderMixdown(); } finally { console.warn = orig; }
  assert.ok(lines.length >= 2);
});

test('a plugin disabled MID-PROJECT (registry entry removed) degrades to a skip, and works again when re-enabled', async () => {
  EFFECT_REGISTRY.pluginX = { label: 'X', category: 'Plugin', paramSchema: [], create: (ctx) => ({ input: ctx.createGain(), output: ctx.createGain(), setParams() {}, setParam() {}, setBypass() {} }) };
  const inserts = [{ type: 'pluginX', params: { a: 1 }, bypassed: false }];
  const { mixer } = mixerWith(inserts);
  const warned = []; mixer.onEffectsSkipped = (s) => warned.push(...s);
  await mixer.playFrom(0); assert.equal(warned.length, 0, 'plugin present: no warning');
  delete EFFECT_REGISTRY.pluginX;                 // what pluginManager.deactivate does
  await mixer.playFrom(0); assert.equal(warned.length, 1, 'plugin gone: skipped + warned, still plays');
  assert.ok(mixer.isPlaying);
  EFFECT_REGISTRY.pluginX = { label: 'X', category: 'Plugin', paramSchema: [], create: (ctx) => ({ input: ctx.createGain(), output: ctx.createGain(), setParams() {}, setParam() {}, setBypass() {} }) };
  try {
    warned.length = 0; await mixer.playFrom(0);
    assert.equal(warned.length, 0, 're-enabled: the effect is built again from the preserved settings');
    assert.ok(mixer.getTrackInsertInstances(mixer.tracks[0].id)[0]);
    assert.deepEqual(inserts, [{ type: 'pluginX', params: { a: 1 }, bypassed: false }]);
  } finally { delete EFFECT_REGISTRY.pluginX; mixer.stop(); }
});

test('user-facing warning text names the effect and track, and differs for exports', () => {
  const skipped = [{ type: 'ringModulatorPlugin', reason: 'missing', ownerName: 'Vocals', ownerId: 't1', ownerKind: 'track' }];
  const play = describeSkippedEffects(skipped, 'play');
  assert.match(play, /Playing without 1 effect unavailable/); assert.match(play, /ringModulatorPlugin/); assert.match(play, /Vocals/);
  assert.match(play, /settings are kept/i);
  const render = describeSkippedEffects(skipped, 'render');
  assert.match(render, /WITHOUT/); assert.match(render, /sound different/);
  assert.equal(describeSkippedEffects([], 'play'), '');
});
