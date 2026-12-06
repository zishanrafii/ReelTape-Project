import test from 'node:test';
import assert from 'node:assert/strict';
import { AutomationLane } from '../src/mixer/automation.js';
import { Track } from '../src/mixer/track.js';
import { Bus } from '../src/mixer/bus.js';

test('automation lane keeps points sorted, replaces near-duplicates and interpolates linear values', () => {
  const lane = new AutomationLane('volume');
  lane.addPoint(2, 1); lane.addPoint(0, 0); lane.addPoint(2.002, 0.8);
  assert.equal(lane.points.length, 2);
  assert.deepEqual(lane.points.map((p) => p.timeSec), [0, 2.002]);
  assert.ok(Math.abs(lane.valueAt(1, 9) - 0.4) < 0.001);
});

test('automation lane supports hold and smooth curve interpolation', () => {
  const hold = new AutomationLane('gain'); hold.addPoint(0, 0.2, 'hold'); hold.addPoint(2, 1);
  assert.equal(hold.valueAt(1, 0), 0.2);
  const smooth = new AutomationLane('gain'); smooth.addPoint(0, 0, 'smooth'); smooth.addPoint(2, 1);
  assert.ok(Math.abs(smooth.valueAt(1, 0) - 0.5) < 1e-9);
});

test('automation modes validate Read, Write, Touch and Latch', () => {
  const lane = new AutomationLane();
  for (const mode of ['write', 'touch', 'latch', 'read']) assert.equal(lane.setMode(mode), mode);
  assert.equal(lane.setMode('invalid'), 'read');
});

test('automation schedules AudioParam ramps and smooth curves on the audio clock', () => {
  const calls = [];
  const param = {
    cancelScheduledValues: (t) => calls.push(['cancel', t]),
    setValueAtTime: (v, t) => calls.push(['set', v, t]),
    linearRampToValueAtTime: (v, t) => calls.push(['linear', v, t]),
    setValueCurveAtTime: (v, t, d) => calls.push(['curve', v.length, t, d])
  };
  const lane = new AutomationLane('volume');
  lane.addPoint(1, 0.5, 'smooth'); lane.addPoint(2, 1, 'linear');
  lane.scheduleOnParam(param, 10, 0, 0.25);
  assert.deepEqual(calls[0], ['cancel', 10]);
  assert.deepEqual(calls[1], ['set', 0.5, 10]);
  assert.deepEqual(calls[2], ['curve', 33, 10, 1]);
  assert.deepEqual(calls[3], ['linear', 1, 12]);
});

test('track and bus effect automation survive serialization and restoration', () => {
  const track = new Track();
  const lane = new AutomationLane('compressor.thresholdDb'); lane.addPoint(0, -30);
  track.effectAutomation['fx1:thresholdDb'] = lane;
  const restored = new Track(); Object.assign(restored, track.toJSON()); restored.restoreAutomation();
  assert.ok(restored.effectAutomation['fx1:thresholdDb'] instanceof AutomationLane);
  assert.equal(restored.effectAutomation['fx1:thresholdDb'].valueAt(0, 0), -30);
  const bus = new Bus(); bus.effectAutomation['fx2:mix'] = lane;
  const restoredBus = Bus.fromJSON(bus.toJSON());
  assert.ok(restoredBus.effectAutomation['fx2:mix'] instanceof AutomationLane);
});
