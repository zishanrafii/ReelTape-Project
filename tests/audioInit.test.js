import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine, MIC_STATE } from '../src/audio/engine.js';
import { Mixer } from '../src/mixer/mixer.js';
import { FakeAudioContext, fakeMediaDevices } from './helpers/fakeAudio.js';

test('audio engine initializes without requesting microphone permission', () => {
  const mediaDevices = fakeMediaDevices();
  const engine = new AudioEngine({ AudioContextCtor: FakeAudioContext, mediaDevices });
  engine.initContext();
  assert.equal(engine.ready, true);
  assert.ok(engine.ctx, 'AudioContext exists');
  assert.ok(engine.effects && engine.analyser && engine.recDestination, 'chain, analyser, recorder destination exist');
  assert.equal(mediaDevices.calls.length, 0, 'getUserMedia must not be called');
  assert.equal(engine.micState, MIC_STATE.IDLE);
  assert.equal(engine.micReady, false);
});

test('initContext works even when the microphone API does not exist', () => {
  const engine = new AudioEngine({ AudioContextCtor: FakeAudioContext, mediaDevices: undefined });
  engine.initContext();
  assert.equal(engine.ready, true);
});

test('initContext is idempotent (one AudioContext)', () => {
  const before = FakeAudioContext.instances;
  const engine = new AudioEngine({ AudioContextCtor: FakeAudioContext, mediaDevices: fakeMediaDevices() });
  engine.initContext(); engine.initContext();
  assert.equal(FakeAudioContext.instances - before, 1);
});

test('real Mixer can be constructed and used on a mic-less engine', () => {
  const engine = new AudioEngine({ AudioContextCtor: FakeAudioContext, mediaDevices: fakeMediaDevices() });
  engine.initContext();
  const mixer = new Mixer(engine.ctx);
  assert.ok(mixer.master, 'master bus exists');
  assert.deepEqual(mixer.tracks, []);
});

test('input gain set before init is applied when the context is created', () => {
  const engine = new AudioEngine({ AudioContextCtor: FakeAudioContext, mediaDevices: fakeMediaDevices() });
  engine.setInputGain(0.4);
  engine.initContext();
  assert.equal(engine.inputGainNode.gain.value, 0.4);
});

test('missing Web Audio support gives a clear error', () => {
  const engine = new AudioEngine({ AudioContextCtor: undefined, mediaDevices: fakeMediaDevices() });
  const prev = globalThis.window; globalThis.window = {};
  try { assert.throws(() => engine.initContext(), /Web Audio is not supported/); }
  finally { if (prev === undefined) delete globalThis.window; else globalThis.window = prev; }
});
