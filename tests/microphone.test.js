import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine, MIC_STATE, MicrophoneError } from '../src/audio/engine.js';
import { acquireRecordingStream } from '../src/recording/recordingAccess.js';
import { Mixer } from '../src/mixer/mixer.js';
import { FakeAudioContext, fakeMediaDevices } from './helpers/fakeAudio.js';

const make = (mediaDevices) => new AudioEngine({ AudioContextCtor: FakeAudioContext, mediaDevices });

test('recording requests microphone access (and only then)', async () => {
  const md = fakeMediaDevices();
  const engine = make(md);
  engine.initContext();
  assert.equal(md.calls.length, 0);
  const stream = await acquireRecordingStream(engine);
  assert.equal(md.calls.length, 1, 'getUserMedia called exactly once by recording');
  assert.equal(md.calls[0].audio.echoCancellation, false, 'original raw-input constraints preserved');
  assert.equal(md.calls[0].audio.noiseSuppression, false);
  assert.equal(md.calls[0].audio.autoGainControl, false);
  assert.ok(stream, 'recording stream returned');
  assert.equal(engine.micState, MIC_STATE.GRANTED);
  assert.equal(engine.ctx.state, 'running', 'context resumed for recording');
});

test('mic is patched into the input chain after grant', async () => {
  const engine = make(fakeMediaDevices());
  engine.initContext();
  await engine.requestMicrophone();
  assert.ok(engine.sourceNode.connections.includes(engine.inputGainNode));
});

test('a granted mic is reused; concurrent requests share one prompt', async () => {
  const md = fakeMediaDevices();
  const engine = make(md);
  await Promise.all([engine.requestMicrophone(), engine.requestMicrophone()]);
  await engine.requestMicrophone();
  assert.equal(md.calls.length, 1);
});

test('permission denial produces a clear MicrophoneError and state', async () => {
  const states = [];
  const engine = make(fakeMediaDevices({ error: { name: 'NotAllowedError' } }));
  engine.onMicStateChange = (s) => states.push(s);
  await assert.rejects(acquireRecordingStream(engine), (e) => {
    assert.ok(e instanceof MicrophoneError);
    assert.equal(e.code, MIC_STATE.DENIED);
    assert.match(e.message, /blocked/i);
    assert.match(e.message, /still work/i, 'tells the user other features are unaffected');
    return true;
  });
  assert.equal(engine.micState, MIC_STATE.DENIED);
  assert.deepEqual(states, [MIC_STATE.REQUESTING, MIC_STATE.DENIED]);
});

test('microphone denial does not break non-recording functionality', async () => {
  const engine = make(fakeMediaDevices({ error: { name: 'NotAllowedError' } }));
  await assert.rejects(engine.requestMicrophone());
  assert.equal(engine.ready, true, 'engine still ready');
  await engine.resume();
  assert.equal(engine.ctx.state, 'running', 'playback context can run');
  const mixer = new Mixer(engine.ctx);
  assert.ok(mixer.master, 'mixer works');
  assert.doesNotThrow(() => { engine.setMonitoring(false); engine.setInputGain(0.5); engine.getLivePeak(); engine.getWaveformData(); });
});

test('denied permission can be retried and then succeeds', async () => {
  let deny = true; const calls = [];
  const md = { getUserMedia: async (c) => { calls.push(c); if (deny) { const e = new Error('no'); e.name = 'NotAllowedError'; throw e; } return { getTracks: () => [] }; } };
  const engine = make(md);
  await assert.rejects(engine.requestMicrophone());
  deny = false;
  await engine.requestMicrophone();
  assert.equal(engine.micState, MIC_STATE.GRANTED);
  assert.equal(calls.length, 2);
});

test('no device / insecure context map to UNAVAILABLE with guidance', async () => {
  const noDevice = make(fakeMediaDevices({ error: { name: 'NotFoundError' } }));
  await assert.rejects(noDevice.requestMicrophone(), (e) => e.code === MIC_STATE.UNAVAILABLE && /No microphone/.test(e.message));
  const insecure = make(undefined);
  await assert.rejects(insecure.requestMicrophone(), (e) => e.code === MIC_STATE.UNAVAILABLE && /secure/.test(e.message));
  assert.equal(insecure.ready, true, 'context still initialised');
});

test('mic busy maps to ERROR state', async () => {
  const engine = make(fakeMediaDevices({ error: { name: 'NotReadableError' } }));
  await assert.rejects(engine.requestMicrophone(), (e) => e.code === MIC_STATE.ERROR);
});

test('releaseMicrophone stops tracks but keeps the engine running', async () => {
  const engine = make(fakeMediaDevices());
  await engine.requestMicrophone();
  const track = engine.mediaStream.getTracks; // ensure stream exists
  assert.ok(track);
  engine.releaseMicrophone();
  assert.equal(engine.micState, MIC_STATE.IDLE);
  assert.equal(engine.ready, true);
  assert.equal(engine.micReady, false);
});
