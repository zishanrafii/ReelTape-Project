import test from 'node:test';
import assert from 'node:assert/strict';
import { exportStandardMidiFile, importStandardMidiFile } from '../src/midi/standardMidiFile.js';
import { activeLyricIndex, resolveVideoSettings, VIDEO_RESOLUTIONS } from '../src/export/videoExport.js';

test('MIDI export writes project title and clip track names and imports clip names', () => {
  const clip = { name: 'Lead Melody', channel: 0, notes: [{ pitch: 64, startBeat: 0, durationBeats: 1, velocity: 0.8 }, { pitch: 67, startBeat: 2, durationBeats: 0.5 }] };
  const buffer = exportStandardMidiFile({ clips: [clip], title: 'Demo Project', bpm: 96 });
  const bytes = new Uint8Array(buffer);
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('Demo Project'));
  assert.ok(text.includes('Lead Melody'));
  const imported = importStandardMidiFile(buffer);
  assert.equal(imported.clips[0].name, 'Lead Melody');
  assert.equal(imported.clips[0].notes.length, 2);
  assert.ok(Math.abs(imported.clips[0].notes[1].velocity - 0.9) < 0.01);
  assert.equal(imported.bpm, 96);
});

test('MIDI Type 0 continues to merge named tracks into a single SMF track', () => {
  const buffer = exportStandardMidiFile({ format: 0, clips: [
    { name: 'Piano', channel: 0, notes: [{ pitch: 60, startBeat: 0, durationBeats: 1, velocity: 0.8 }] },
    { name: 'Bass', channel: 1, notes: [{ pitch: 36, startBeat: 1, durationBeats: 1, velocity: 0.8 }] }
  ] });
  const parsed = importStandardMidiFile(buffer);
  assert.equal(parsed.format, 0);
  assert.equal(parsed.clips.length, 2);
  assert.deepEqual(parsed.clips.map((clip) => clip.channel).sort(), [0, 1]);
  assert.ok(parsed.clips.every((clip) => clip.notes.length === 1));
});

test('video resolution presets resolve to supported dimensions', () => {
  assert.deepEqual(resolveVideoSettings({ resolution: '1080p', fps: 30 }), { width: 1920, height: 1080, fps: 30, mode: 'waveform' });
  assert.deepEqual(resolveVideoSettings({ resolution: 'portrait-720p', fps: 24, mode: 'timeline' }), { width: 720, height: 1280, fps: 24, mode: 'timeline' });
  assert.deepEqual(VIDEO_RESOLUTIONS['square-1080'], [1080, 1080]);
});

test('video settings reject unsafe dimensions and unsupported frame rates', () => {
  assert.throws(() => resolveVideoSettings({ width: 100, height: 100 }), /dimensions/);
  assert.throws(() => resolveVideoSettings({ fps: 29 }), /Frame rate/);
});

test('lyric active-line selection ignores untimed lines and follows timestamps', () => {
  const lines = [{ text: 'Untimed', time: null }, { text: 'First', time: 2 }, { text: 'Second', time: 5 }];
  assert.equal(activeLyricIndex(lines, 1), -1);
  assert.equal(activeLyricIndex(lines, 3), 1);
  assert.equal(activeLyricIndex(lines, 8), 2);
});
