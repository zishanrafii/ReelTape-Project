import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Track } from '../src/mixer/track.js';
import { Bus } from '../src/mixer/bus.js';
import { resolveSendMode } from '../src/mixer/mixer.js';

const fakeBuffer = { duration: 4 };

test('aux send mode defaults to post-fader for legacy projects', () => {
  const track = new Track({ name: 'Lead Vocal', buffer: fakeBuffer });
  track.sends.aux1 = 0.5;
  assert.equal(resolveSendMode(track, 'aux1'), 'post');
  assert.equal(track.toJSON().sendModes.aux1, undefined);
});

test('pre/post send mode is serialized and restored with the track', () => {
  const original = new Track({ name: 'Lead Vocal', buffer: fakeBuffer });
  original.sends.aux1 = 0.65;
  original.sendModes.aux1 = 'pre';
  const restored = new Track();
  Object.assign(restored, original.toJSON());
  restored.restoreAutomation();
  assert.equal(restored.sends.aux1, 0.65);
  assert.equal(resolveSendMode(restored, 'aux1'), 'pre');
  assert.equal(restored.volumeAutomation.valueAt(0, 1), 1);
});

test('invalid send modes safely fall back to post-fader', () => {
  const track = new Track();
  track.sends.aux1 = 0.4;
  track.sendModes.aux1 = 'sidechain-ish';
  assert.equal(resolveSendMode(track, 'aux1'), 'post');
  const restored = new Track();
  Object.assign(restored, { sends: { aux1: 0.4 }, sendModes: { aux1: 'invalid' } });
  restored.restoreAutomation();
  assert.equal(restored.sendModes.aux1, 'post');
});

test('group and aux bus state survives JSON roundtrip', () => {
  const group = new Bus({ name: 'Vocals', type: 'group' });
  group.gainValue = 0.82;
  group.muted = true;
  const aux = new Bus({ name: 'Plate Reverb', type: 'aux' });
  aux.gainValue = 0.7;
  const restoredGroup = Bus.fromJSON(group.toJSON());
  const restoredAux = Bus.fromJSON(aux.toJSON());
  assert.equal(restoredGroup.type, 'group');
  assert.equal(restoredGroup.gainValue, 0.82);
  assert.equal(restoredGroup.muted, true);
  assert.equal(restoredAux.type, 'aux');
  assert.equal(restoredAux.gainValue, 0.7);
});

test('bus volume automation is serialized and restored as an AutomationLane', () => {
  const bus = new Bus({ name: 'Vocal Group', type: 'group' });
  bus.volumeAutomation.addPoint(0, 0.4);
  bus.volumeAutomation.addPoint(3, 0.9);
  const restored = Bus.fromJSON(bus.toJSON());
  assert.equal(restored.volumeAutomation.valueAt(1.5, 1), 0.65);
  assert.equal(restored.volumeAutomation.valueAt(4, 1), 0.9);
  assert.equal(restored.volumeAutomation.enabled, true);
});

test('legacy buses without automation restore a default lane', () => {
  const restored = Bus.fromJSON({ id: 'legacy-bus', name: 'Legacy', type: 'aux', gainValue: 0.75 });
  assert.equal(restored.volumeAutomation.valueAt(10, restored.gainValue), 0.75);
});

test('routing validator detects stale and unsupported track routes, then repairs them safely', async () => {
  const { Mixer } = await import('../src/mixer/mixer.js');
  const { FakeAudioContext } = await import('./helpers/fakeAudio.js');
  const mixer = new Mixer(new FakeAudioContext());
  const track = new Track();
  const group = mixer.addBus({ name: 'Group', type: 'group' });
  const aux = mixer.addBus({ name: 'Aux', type: 'aux' });
  track.busId = aux.id;
  track.sends.missing = 0.4;
  track.sends[group.id] = 0.2;
  mixer.addTrack(track);
  const report = mixer.validateRouting();
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.code === 'track-route-not-group'));
  assert.ok(report.issues.some((issue) => issue.code === 'missing-aux-bus'));
  assert.ok(report.issues.some((issue) => issue.code === 'send-target-not-aux'));
  const repaired = mixer.repairRouting();
  assert.equal(repaired.after.valid, true);
  assert.equal(track.busId, null);
  assert.deepEqual(track.sends, {});
});

test('bus fader automation is scheduled when live playback starts', async () => {
  const { Mixer } = await import('../src/mixer/mixer.js');
  const { FakeAudioContext } = await import('./helpers/fakeAudio.js');
  const mixer = new Mixer(new FakeAudioContext());
  const bus = mixer.addBus({ name: 'Automation Bus', type: 'group' });
  bus.volumeAutomation.addPoint(0, 0.25);
  bus.volumeAutomation.addPoint(4, 0.8);
  let scheduled = null;
  const original = bus.volumeAutomation.scheduleOnParam.bind(bus.volumeAutomation);
  bus.volumeAutomation.scheduleOnParam = (...args) => { scheduled = args; return original(...args); };
  await mixer.playFrom(1.5);
  assert.ok(scheduled);
  assert.equal(scheduled[2], 1.5);
  assert.equal(scheduled[3], 1);
  mixer.stop();
});

test('routing repair removes duplicate bus IDs deterministically and keeps the first bus', async () => {
  const { Mixer } = await import('../src/mixer/mixer.js');
  const { FakeAudioContext } = await import('./helpers/fakeAudio.js');
  const mixer = new Mixer(new FakeAudioContext());
  const first = new Bus({ name: 'First', type: 'group' });
  const duplicate = new Bus({ name: 'Duplicate', type: 'aux' });
  duplicate.id = first.id;
  mixer.buses.push(first, duplicate);
  const result = mixer.repairRouting();
  assert.equal(result.before.valid, false);
  assert.equal(mixer.buses.length, 1);
  assert.equal(mixer.getBus(first.id).name, 'First');
  assert.equal(result.after.valid, true);
});
