import test from 'node:test';
import assert from 'node:assert/strict';
import { getCompatibilityReport, identifyPlatform } from '../src/platform/compatibility.js';

function mockEnv(overrides = {}) {
  const mediaRecorder = class MediaRecorder {};
  mediaRecorder.isTypeSupported = (type) => type.includes('webm');
  const win = {
    AudioContext: class AudioContext {},
    OfflineAudioContext: class OfflineAudioContext {},
    MediaRecorder: mediaRecorder,
    showSaveFilePicker() {},
    matchMedia: () => ({ matches: true }),
    ontouchstart: null,
    ...overrides.window,
  };
  return {
    window: win,
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      platform: 'Win32', maxTouchPoints: 1,
      mediaDevices: { getUserMedia() {} },
      storage: { persist() {}, estimate() {} },
      serviceWorker: {}, requestMIDIAccess() {}, wakeLock: { request() {} },
      ...overrides.navigator,
    },
    indexedDB: {}, isSecureContext: true,
    ...overrides,
  };
}

test('identifies common desktop browsers and operating systems', () => {
  assert.deepEqual(identifyPlatform(mockEnv()), {
    browser: 'Chrome / Chromium', os: 'Windows', userAgent: mockEnv().navigator.userAgent,
  });
  assert.equal(identifyPlatform({ navigator: { userAgent: 'Mozilla/5.0 (iPhone) Version/17.0 Safari/604.1' } }).os, 'iOS / iPadOS');
  assert.equal(identifyPlatform({ navigator: { userAgent: 'Firefox/120.0' } }).browser, 'Firefox');
  assert.equal(identifyPlatform({ navigator: { userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 } }).os, 'iOS / iPadOS');
});

test('reports supported capabilities without treating optional APIs as mandatory', () => {
  const report = getCompatibilityReport(mockEnv());
  assert.equal(report.overall, 'ready-with-limitations');
  assert.equal(report.rows.find((r) => r.name === 'Web Audio playback').status, 'available');
  assert.equal(report.rows.find((r) => r.name === 'WebM video export').status, 'available');
  assert.equal(report.rows.find((r) => r.name === 'Touch input').status, 'available');
});

test('marks secure-context APIs unavailable on insecure origins', () => {
  const report = getCompatibilityReport(mockEnv({ isSecureContext: false }));
  assert.equal(report.rows.find((r) => r.name === 'Microphone recording').status, 'unavailable');
  assert.equal(report.rows.find((r) => r.name === 'Service worker / PWA').status, 'unavailable');
  assert.equal(report.rows.find((r) => r.name === 'Web MIDI hardware input').status, 'unavailable');
});

test('handles a minimal browser without optional media APIs', () => {
  const report = getCompatibilityReport({ navigator: {}, window: {}, isSecureContext: false });
  assert.equal(report.overall, 'partial-support');
  assert.ok(report.rows.every((row) => ['available', 'limited', 'unavailable'].includes(row.status)));
  assert.equal(report.rows.find((r) => r.name === 'MediaRecorder audio export').status, 'unavailable');
});
