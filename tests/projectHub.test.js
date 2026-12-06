// Phase 2 — Project Hub logic: summaries, naming, search/sort, templates,
// landing tab, validation, visuals, formatting, menu keyboard model.
// Pure functions, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeProject, normalizeSummary, validateProjectName, uniqueProjectName, copyName, filterAndSort, visualBars, visualColorIndex,
  formatRelativeTime, formatDuration, describeProject, TEMPLATES, getTemplate, pickLandingTab, validateProjectRecord,
  computeAudioPeaks, computeMidiPeaks, projectDuration, MAX_NAME_LENGTH, PEAK_BINS
} from '../src/storage/projectSummary.js';
import { nextMenuIndex } from '../src/ui/ds/menu.js';
import { escapeHtml } from '../src/utils/escapeHtml.js';

const EVIL = '<img src=x onerror=alert(1)>';
const rec = (o = {}) => ({ id: 'p1', name: 'My Song', updatedAt: 1000, bpm: 96, tracks: [{}, {}, {}], lyrics: { lines: [], key: 'A minor' }, ...o });

test('summary: facts come from the record, nothing is invented', () => {
  const s = summarizeProject(rec({ createdAt: 500, favorite: true, savedBy: 'auto' }), { durationSec: 63.4 });
  assert.equal(s.id, 'p1'); assert.equal(s.name, 'My Song'); assert.equal(s.trackCount, 3); assert.equal(s.bpm, 96);
  assert.equal(s.key, 'A minor'); assert.equal(s.durationSec, 63.4); assert.equal(s.favorite, true); assert.equal(s.savedBy, 'auto');
  assert.equal(s.isEmpty, false); assert.equal(s.peaks, null, 'no peaks unless the live app supplied real ones');
});
test('summary: legacy record (no midi, no summary, no createdAt, no savedBy) is handled with safe defaults', () => {
  const s = summarizeProject({ id: 'old', name: 'Old', updatedAt: 5, bpm: 100, tracks: [{ meta: { name: 'Take 1' } }], lyrics: { lines: [] } });
  assert.equal(s.trackCount, 1); assert.equal(s.createdAt, null); assert.equal(s.savedBy, null); assert.equal(s.durationSec, null);
  assert.equal(s.noteCount, 0); assert.equal(s.key, null); assert.equal(s.sampler, false);
});
test('summary: MIDI notes, drum steps, sampler and lyrics make a project non-empty; empty is detected', () => {
  assert.equal(summarizeProject({ id: 'e', name: 'E', tracks: [], lyrics: { lines: [] } }).isEmpty, true);
  const midi = summarizeProject({ id: 'm', name: 'M', tracks: [], midi: { clips: [{ notes: [{}, {}] }, { notes: [{}] }] } });
  assert.equal(midi.noteCount, 3); assert.equal(midi.isEmpty, false);
  assert.equal(summarizeProject({ id: 'd', name: 'D', midi: { clips: [], drumPattern: { tracks: { kick: [1, 0, 1], snare: [0, 1] } } } }).drumSteps, 3);
  assert.equal(summarizeProject({ id: 's', name: 'S', midi: { clips: [], sampler: { name: 'k.wav' } } }).sampler, true);
  assert.equal(summarizeProject({ id: 'l', name: 'L', lyrics: { lines: [{ text: '  ' }, { text: 'hello' }] } }).hasLyrics, true);
  assert.equal(summarizeProject({ id: 'l', name: 'L', lyrics: { lines: [{ text: '   ' }] } }).hasLyrics, false);
});
test('summary: malformed / hostile input never throws and always yields a safe shape', () => {
  for (const bad of [null, undefined, 42, 'x', [], { tracks: 'no', midi: 5, lyrics: 7, bpm: 'fast', name: 99, updatedAt: 'yesterday' }, { id: {}, name: {}, peaks: 'zzz' }]) {
    const s = summarizeProject(bad);
    assert.equal(typeof s.name, 'string'); assert.ok(s.name.length > 0);
    assert.equal(typeof s.trackCount, 'number'); assert.equal(typeof s.updatedAt, 'number');
    assert.equal(s.id === '' || typeof s.id === 'string', true);
  }
  const n = normalizeSummary({ id: 'x', name: EVIL, peaks: [5, -1, 'a', 0.5], trackCount: -9, bpm: 'x', durationSec: -3 });
  assert.deepEqual(n.peaks, [1, 0, 0, 0.5]); assert.equal(n.trackCount, 0); assert.equal(n.bpm, null); assert.equal(n.durationSec, null);
  assert.equal(n.name, EVIL, 'text is kept as text (escaped at render time)');
});
test('summary: out-of-range BPM is dropped, long names are capped, Unicode is preserved', () => {
  assert.equal(summarizeProject(rec({ bpm: 5 })).bpm, null);
  assert.equal(summarizeProject(rec({ bpm: 9999 })).bpm, null);
  assert.equal(summarizeProject(rec({ bpm: 96.4 })).bpm, 96);
  assert.equal([...summarizeProject(rec({ name: 'é'.repeat(200) })).name].length, MAX_NAME_LENGTH);
  assert.equal(summarizeProject(rec({ name: 'Ünïcödé 歌 🎸' })).name, 'Ünïcödé 歌 🎸');
});
test('rename validation: empty/whitespace rejected, trimmed, unicode kept, control/bidi chars removed, length capped', () => {
  assert.equal(validateProjectName('').ok, false);
  assert.equal(validateProjectName('   \t ').ok, false);
  assert.equal(validateProjectName(null).ok, false);
  assert.deepEqual(validateProjectName('  Midnight   Run  '), { ok: true, value: 'Midnight Run', error: null });
  assert.equal(validateProjectName('夜の歌 🎹').value, '夜の歌 🎹');
  assert.equal(validateProjectName('a\u0000b\u202Ec\u200Bd').value, 'a b c d');
  assert.equal(validateProjectName('x'.repeat(MAX_NAME_LENGTH + 1)).ok, false);
  assert.equal(validateProjectName('x'.repeat(MAX_NAME_LENGTH)).ok, true);
  assert.equal(validateProjectName(EVIL).ok, true, 'markup is allowed as TEXT; safety comes from escaping at render time');
  assert.equal(escapeHtml(validateProjectName(EVIL).value), '&lt;img src=x onerror=alert(1)&gt;');
});
test('unique + copy names', () => {
  assert.equal(uniqueProjectName('Untitled Song', []), 'Untitled Song');
  assert.equal(uniqueProjectName('Untitled Song', ['Untitled Song']), 'Untitled Song 2');
  assert.equal(uniqueProjectName('Untitled Song', ['untitled song', 'Untitled Song 2']), 'Untitled Song 3');
  assert.equal(uniqueProjectName('', ['Untitled Song']), 'Untitled Song 2');
  assert.equal(copyName('My Song', ['My Song']), 'My Song copy');
  assert.equal(copyName('My Song', ['My Song', 'My Song copy']), 'My Song copy 2');
  assert.ok([...copyName('x'.repeat(MAX_NAME_LENGTH), [])].length <= MAX_NAME_LENGTH);
});

const list = [
  { id: 'a', name: 'Éclair Blues', updatedAt: 300, durationSec: 120, favorite: false, bpm: 80, key: 'E minor' },
  { id: 'b', name: 'beat tape 2', updatedAt: 100, durationSec: null, favorite: true, bpm: 92, key: null },
  { id: 'c', name: 'Beat tape 10', updatedAt: 200, durationSec: 300, favorite: true, bpm: 92, key: 'C' },
  { id: 'd', name: '歌 demo', updatedAt: 400, durationSec: 5, favorite: false, bpm: null, key: null }
];
test('list: empty list and unknown sort are safe', () => {
  assert.deepEqual(filterAndSort([], {}), []); assert.deepEqual(filterAndSort(null, {}), []);
  assert.deepEqual(filterAndSort(list, { sort: 'bogus' }).map((s) => s.id), ['d', 'a', 'c', 'b']);
});
test('list: sorts — recent, name (natural, accent-insensitive), duration (unknown last)', () => {
  assert.deepEqual(filterAndSort(list, { sort: 'recent' }).map((s) => s.id), ['d', 'a', 'c', 'b']);
  const byName = filterAndSort(list, { sort: 'name' }).map((s) => s.name);
  assert.ok(byName.indexOf('beat tape 2') < byName.indexOf('Beat tape 10'), 'natural numeric order: 2 before 10');
  assert.deepEqual(filterAndSort(list, { sort: 'duration' }).map((s) => s.id), ['c', 'a', 'd', 'b']);
});
test('list: search is case/accent-insensitive, matches name, key and BPM, all tokens must match', () => {
  assert.deepEqual(filterAndSort(list, { query: 'eclair' }).map((s) => s.id), ['a']);
  assert.deepEqual(filterAndSort(list, { query: 'BEAT' }).map((s) => s.id).sort(), ['b', 'c']);
  assert.deepEqual(filterAndSort(list, { query: 'beat 10' }).map((s) => s.id), ['c']);
  assert.deepEqual(filterAndSort(list, { query: 'e minor' }).map((s) => s.id), ['a']);
  assert.deepEqual(filterAndSort(list, { query: '92' }).map((s) => s.id).sort(), ['b', 'c']);
  assert.deepEqual(filterAndSort(list, { query: '歌' }).map((s) => s.id), ['d']);
  assert.deepEqual(filterAndSort(list, { query: 'zzz' }), []);
  assert.equal(filterAndSort(list, { query: '   ' }).length, 4);
});
test('list: favorites filter composes with search and does not mutate the input', () => {
  const copy = JSON.stringify(list);
  assert.deepEqual(filterAndSort(list, { favoritesOnly: true }).map((s) => s.id), ['c', 'b']);
  assert.deepEqual(filterAndSort(list, { favoritesOnly: true, query: '10' }).map((s) => s.id), ['c']);
  assert.equal(JSON.stringify(list), copy);
});
test('list: 500 projects filter + sort stays fast', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ id: `p${i}`, name: `Song ${i} ${i % 7 ? 'demo' : 'beat'}`, updatedAt: i, durationSec: i, favorite: i % 5 === 0, bpm: 90 + (i % 30), key: null }));
  const t0 = Date.now(); const r = filterAndSort(many, { query: 'beat', sort: 'name' }); const dt = Date.now() - t0;
  assert.ok(r.length > 0 && r.every((s) => /beat/i.test(s.name))); assert.ok(dt < 100, `took ${dt} ms`);
});
test('visual: deterministic per project id, themed colour index in 1..8, empty projects are flat', () => {
  const a = visualBars({ id: 'proj_abc', isEmpty: false }), b = visualBars({ id: 'proj_abc', isEmpty: false }), c = visualBars({ id: 'proj_xyz', isEmpty: false });
  assert.deepEqual(a, b); assert.notDeepEqual(a, c); assert.equal(a.length, 32);
  assert.ok(a.every((v) => v >= 0.08 && v <= 1));
  assert.ok(visualBars({ id: 'e', isEmpty: true }).every((v) => v === 0.08));
  for (const id of ['a', 'b', 'proj_1', 'proj_2', '歌']) { const i = visualColorIndex({ id }); assert.ok(i >= 1 && i <= 8); assert.equal(i, visualColorIndex({ id })); }
});
test('visual: real peaks win over the deterministic fallback', () => {
  const peaks = Array.from({ length: PEAK_BINS }, (_, i) => (i === 10 ? 1 : 0.2));
  const bars = visualBars({ id: 'p', isEmpty: false, peaks }, 48);
  assert.equal(bars[10], 1); assert.equal(bars[0], 0.2);
});
test('peaks: real audio peaks follow offset/trim/mute; cheap on a long buffer; null when nothing audible', () => {
  const data = new Float32Array(8000); for (let i = 4000; i < 8000; i++) data[i] = 0.8;
  const buffer = { duration: 1, getChannelData: () => data };
  const p = computeAudioPeaks([{ buffer, offsetSec: 0, trimStart: 0, trimEnd: 1, gain: 1 }], 1, 8);
  assert.equal(p.length, 8); assert.ok(p.slice(0, 3).every((v) => v === 0)); assert.ok(p.slice(5).every((v) => v === 1));
  const shifted = computeAudioPeaks([{ buffer, offsetSec: 1, trimStart: 0, trimEnd: 1 }], 2, 8);
  assert.ok(shifted.slice(0, 4).every((v) => v === 0));
  assert.equal(computeAudioPeaks([{ buffer, muted: true }], 1), null);
  assert.equal(computeAudioPeaks([], 1), null); assert.equal(computeAudioPeaks([{ buffer }], 0), null);
  const bigData = new Float32Array(44100 * 600).fill(0.1);
  const big = { duration: 600, getChannelData: () => bigData };
  const t0 = Date.now(); const bp = computeAudioPeaks([{ buffer: big, offsetSec: 0, trimStart: 0, trimEnd: 600 }], 600);
  assert.ok(Date.now() - t0 < 100, `sparse sampling keeps a 10-minute track cheap (took ${Date.now() - t0} ms)`);
  assert.equal(bp.length, 48); assert.ok(bp.every((v) => v === 1));
});
test('peaks: MIDI-only projects use note density; duration uses trims and offsets', () => {
  const p = computeMidiPeaks([{ lengthBeats: 8, notes: [{ startBeat: 0, durationBeats: 2, velocity: 1 }, { startBeat: 6, durationBeats: 1, velocity: 0.5 }] }], 8);
  assert.equal(p.length, 8); assert.equal(p[0], 1); assert.equal(p[3], 0); assert.equal(p[6], 0.5);
  assert.equal(computeMidiPeaks([], 8), null); assert.equal(computeMidiPeaks([{ notes: [] }], 8), null);
  assert.equal(projectDuration([{ buffer: {}, offsetSec: 2, trimStart: 1, trimEnd: 4 }, { buffer: {}, offsetSec: 0, trimStart: 0, trimEnd: 3 }, { offsetSec: 99 }]), 5);
});
test('formatting: relative time, duration and described facts omit what is missing', () => {
  const now = 1_000_000_000_000;
  assert.equal(formatRelativeTime(now - 10_000, now), 'Just now'); assert.equal(formatRelativeTime(now - 12 * 60_000, now), '12 min ago');
  assert.equal(formatRelativeTime(now - 3 * 3600_000, now), '3 h ago'); assert.equal(formatRelativeTime(now - 26 * 3600_000, now), 'Yesterday');
  assert.equal(formatRelativeTime(now - 5 * 86400_000, now), '5 days ago'); assert.equal(formatRelativeTime(0, now), 'Not saved yet'); assert.equal(formatRelativeTime(NaN, now), 'Not saved yet');
  assert.equal(formatRelativeTime(now + 5 * 60_000, now), 'Just now');
  assert.equal(formatDuration(42), '0:42'); assert.equal(formatDuration(187.2), '3:07'); assert.equal(formatDuration(3725), '1:02:05'); assert.equal(formatDuration(0), null); assert.equal(formatDuration(null), null);
  assert.deepEqual(describeProject(summarizeProject(rec(), { durationSec: 63 })), ['3 tracks', '96 BPM', 'A minor', '1:03']);
  assert.deepEqual(describeProject(summarizeProject({ id: 'x', name: 'x' })), ['Empty project']);
  assert.deepEqual(describeProject(summarizeProject({ id: 'x', name: 'x', tracks: [{}], lyrics: { lines: [] } })), ['1 track']);
  assert.deepEqual(describeProject(summarizeProject({ id: 'x', name: 'x', bpm: 90, midi: { clips: [{ notes: [{}] }] } })), ['1 note', '90 BPM']);
});
test('templates: every template maps to a real tab, valid BPM and a real MIDI instrument', () => {
  const tabs = ['record', 'mixer', 'timeline', 'midi', 'effects', 'lyrics', 'ai', 'export', 'projects'];
  const instruments = ['synth', 'bass', 'guitar', 'orchestra', 'sampler', null];
  assert.ok(TEMPLATES.length >= 4 && TEMPLATES[0].id === 'blank');
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length);
  for (const t of TEMPLATES) { assert.ok(tabs.includes(t.tab), t.id); assert.ok(t.bpm >= 40 && t.bpm <= 220, t.id); assert.ok(instruments.includes(t.instrument), t.id); assert.ok(t.label && t.description, t.id); }
  assert.equal(getTemplate('nope').id, 'blank'); assert.equal(getTemplate('beat').tab, 'midi');
});
test('landing tab is chosen from facts', () => {
  assert.equal(pickLandingTab(null), 'record');
  assert.equal(pickLandingTab(summarizeProject({ id: 'a', name: 'a' })), 'record');
  assert.equal(pickLandingTab(summarizeProject({ id: 'a', name: 'a', tracks: [{}] })), 'mixer');
  assert.equal(pickLandingTab(summarizeProject({ id: 'a', name: 'a', midi: { clips: [{ notes: [{}] }] } })), 'midi');
  assert.equal(pickLandingTab(summarizeProject({ id: 'a', name: 'a', lyrics: { lines: [{ text: 'hi' }] } })), 'lyrics');
});
test('record validation: accepts legacy + new records, rejects structurally damaged ones with a reason', () => {
  assert.equal(validateProjectRecord(rec()).ok, true);
  assert.equal(validateProjectRecord({ id: 'x', name: 'legacy' }).ok, true);
  for (const [bad, why] of [[null, /missing/], [{ name: 'no id' }, /identifier/], [{ id: 'x', tracks: 'nope' }, /track list/], [{ id: 'x', audio: {} }, /audio/], [{ id: 'x', midi: 4 }, /MIDI/], [{ id: 'x', buses: 'z' }, /bus/]]) {
    const r = validateProjectRecord(bad); assert.equal(r.ok, false); assert.match(r.reason, why);
  }
});
test('menu keyboard model: arrows wrap and skip disabled items; Home/End; other keys ignored', () => {
  const en = [true, false, true, true];
  assert.equal(nextMenuIndex('ArrowDown', 0, en), 2); assert.equal(nextMenuIndex('ArrowDown', 3, en), 0);
  assert.equal(nextMenuIndex('ArrowUp', 0, en), 3); assert.equal(nextMenuIndex('ArrowUp', 2, en), 0);
  assert.equal(nextMenuIndex('ArrowDown', -1, en), 0);
  assert.equal(nextMenuIndex('Home', 3, en), 0); assert.equal(nextMenuIndex('End', 0, en), 3);
  assert.equal(nextMenuIndex('End', 0, [true, true, false]), 1);
  assert.equal(nextMenuIndex('a', 0, en), null); assert.equal(nextMenuIndex('ArrowDown', 0, [false, false]), null); assert.equal(nextMenuIndex('ArrowDown', 0, []), null);
});
