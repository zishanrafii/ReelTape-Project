import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getMeterLoopDelay } from '../src/utils/performance.js';

test('meter loop stays at interactive cadence during playback even off the mixer tab', () => {
  assert.equal(getMeterLoopDelay({ isPlaying: true, isMixerVisible: false, isDocumentVisible: true }), 16);
});

test('visible mixer meters refresh at interactive cadence while idle', () => {
  assert.equal(getMeterLoopDelay({ isPlaying: false, isMixerVisible: true, isDocumentVisible: true }), 16);
});

test('idle non-mixer views back off to a quarter-second cadence', () => {
  assert.equal(getMeterLoopDelay({ isPlaying: false, isMixerVisible: false, isDocumentVisible: true }), 250);
});

test('hidden idle pages use a one-second cadence', () => {
  assert.equal(getMeterLoopDelay({ isPlaying: false, isMixerVisible: false, isDocumentVisible: false }), 1000);
});

test('playback cadence takes priority over hidden-page visibility', () => {
  assert.equal(getMeterLoopDelay({ isPlaying: true, isMixerVisible: false, isDocumentVisible: false }), 16);
});
