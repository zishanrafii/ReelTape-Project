// src/storage/projectSummary.js
// Pure helpers for the Project Hub (Phase 2): a small, cheap-to-load "summary"
// of each project, formatting, search/sort, naming rules and templates.
// No DOM, no IndexedDB — everything here is unit-tested.
//
// A summary is DERIVED from a project record (never authoritative): it is
// rebuilt from the record whenever the record is saved, so the Hub can list
// hundreds of projects without loading their audio.

export const SUMMARY_VERSION = 1;
export const PEAK_BINS = 48;
export const MAX_NAME_LENGTH = 80;
export const DEFAULT_PROJECT_NAME = 'Untitled Song';

const isObj = (v) => v !== null && typeof v === 'object';
const num = (v, fb = null) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
const arr = (v) => (Array.isArray(v) ? v : []);

// ---------------------------------------------------------------- names
// Control characters and bidi overrides are stripped (spoofing / invisible
// names); everything else, including emoji and non-Latin scripts, is kept.
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export function validateProjectName(raw) {
  if (typeof raw !== 'string') return { ok: false, value: '', error: 'Enter a name for your project.' };
  const value = raw.replace(UNSAFE_NAME_CHARS, ' ').replace(/\s+/g, ' ').trim();
  if (!value) return { ok: false, value: '', error: 'Enter a name for your project.' };
  if ([...value].length > MAX_NAME_LENGTH) return { ok: false, value, error: `Keep the name under ${MAX_NAME_LENGTH} characters.` };
  return { ok: true, value, error: null };
}

// "Untitled Song" -> "Untitled Song 2" when the base is taken (case-insensitive).
export function uniqueProjectName(base, existingNames) {
  const taken = new Set(arr(existingNames).map((n) => String(n).trim().toLowerCase()));
  const root = (validateProjectName(base).value || DEFAULT_PROJECT_NAME);
  if (!taken.has(root.toLowerCase())) return root;
  for (let i = 2; i < 10000; i++) {
    const suffix = ` ${i}`;
    const candidate = [...root].slice(0, MAX_NAME_LENGTH - suffix.length).join('') + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${root} ${Date.now()}`;
}

export function copyName(name, existingNames) {
  const suffix = ' copy';
  const base = [...(validateProjectName(name).value || DEFAULT_PROJECT_NAME)].slice(0, MAX_NAME_LENGTH - suffix.length).join('') + suffix;
  return uniqueProjectName(base, existingNames);
}

// ------------------------------------------------------------- summaries
function midiStats(midi) {
  let noteCount = 0;
  for (const c of arr(isObj(midi) ? midi.clips : [])) noteCount += arr(isObj(c) ? c.notes : []).length;
  let drumSteps = 0;
  const tracks = isObj(midi) && isObj(midi.drumPattern) && isObj(midi.drumPattern.tracks) ? midi.drumPattern.tracks : {};
  for (const row of Object.values(tracks)) for (const v of arr(row)) if (v) drumSteps++;
  const sampler = !!(isObj(midi) && isObj(midi.sampler) && (midi.sampler.audio || midi.sampler.name));
  return { noteCount, drumSteps, sampler };
}

// Builds a summary from a stored/serialized project record. `extra` lets the
// live app supply data only it has (real waveform peaks, duration).
export function summarizeProject(project, extra = {}) {
  const p = isObj(project) ? project : {};
  const { noteCount, drumSteps, sampler } = midiStats(p.midi);
  const lyr = isObj(p.lyrics) ? p.lyrics : {};
  const hasLyrics = arr(lyr.lines).some((l) => isObj(l) && typeof l.text === 'string' && l.text.trim());
  const trackCount = arr(p.tracks).length;
  const key = typeof lyr.key === 'string' && lyr.key.trim() ? lyr.key.trim().slice(0, 24) : null;
  const bpm = num(p.bpm);
  return normalizeSummary({
    id: p.id,
    name: p.name,
    createdAt: num(p.createdAt),
    updatedAt: num(p.updatedAt, 0),
    bpm: bpm && bpm >= 20 && bpm <= 400 ? Math.round(bpm) : null,
    trackCount,
    durationSec: num(extra.durationSec),
    key,
    noteCount,
    drumSteps,
    sampler,
    hasLyrics,
    favorite: !!p.favorite,
    savedBy: p.savedBy === 'auto' || p.savedBy === 'manual' ? p.savedBy : null,
    peaks: extra.peaks || null
  });
}

// Coerces ANY input (including hostile/corrupt stored rows) into a safe summary.
export function normalizeSummary(raw) {
  const r = isObj(raw) ? raw : {};
  const name = validateProjectName(typeof r.name === 'string' ? r.name : '').value || DEFAULT_PROJECT_NAME;
  const peaks = Array.isArray(r.peaks) && r.peaks.length
    ? r.peaks.slice(0, PEAK_BINS).map((v) => Math.max(0, Math.min(1, num(v, 0))))
    : null;
  const count = (v) => Math.max(0, Math.floor(num(v, 0)));
  const s = {
    v: SUMMARY_VERSION,
    id: typeof r.id === 'string' ? r.id : '',
    name: [...name].slice(0, MAX_NAME_LENGTH).join(''),
    createdAt: num(r.createdAt),
    updatedAt: num(r.updatedAt, 0),
    bpm: num(r.bpm),
    trackCount: count(r.trackCount),
    durationSec: num(r.durationSec) !== null && r.durationSec >= 0 ? r.durationSec : null,
    key: typeof r.key === 'string' && r.key ? r.key.slice(0, 24) : null,
    noteCount: count(r.noteCount),
    drumSteps: count(r.drumSteps),
    sampler: !!r.sampler,
    hasLyrics: !!r.hasLyrics,
    favorite: !!r.favorite,
    savedBy: r.savedBy === 'auto' || r.savedBy === 'manual' ? r.savedBy : null,
    peaks
  };
  s.isEmpty = s.trackCount === 0 && s.noteCount === 0 && s.drumSteps === 0 && !s.sampler && !s.hasLyrics;
  return s;
}

// ----------------------------------------------------------- live peaks
const coarseCache = new WeakMap(); // AudioBuffer -> Float32Array(256) of 0..1 peaks
const COARSE = 256;

function coarsePeaks(buffer) {
  let c = coarseCache.get(buffer);
  if (c) return c;
  c = new Float32Array(COARSE);
  const data = buffer.getChannelData(0);
  const len = data.length;
  const per = Math.max(1, Math.floor(len / COARSE));
  const stride = Math.max(1, Math.floor(per / 400)); // <= ~400 samples per bin: bounded cost for long files
  for (let b = 0; b < COARSE; b++) {
    let peak = 0;
    const end = Math.min(len, (b + 1) * per);
    for (let i = b * per; i < end; i += stride) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
    c[b] = peak;
  }
  coarseCache.set(buffer, c);
  return c;
}

// Real "shape of the song": for each of `bins` slices of the project timeline,
// the loudest audible clip peak. Cheap (bounded sampling, per-buffer cache).
export function computeAudioPeaks(tracks, durationSec, bins = PEAK_BINS) {
  const live = arr(tracks).filter((t) => t && t.buffer && !t.muted);
  if (!live.length || !(durationSec > 0)) return null;
  const out = new Array(bins).fill(0);
  for (const t of live) {
    const coarse = coarsePeaks(t.buffer);
    const bufDur = t.buffer.duration || 0;
    if (!(bufDur > 0)) continue;
    const gain = Math.min(1, Math.max(0, num(t.gain, 1)));
    const trimStart = num(t.trimStart, 0), trimEnd = num(t.trimEnd, bufDur), offset = num(t.offsetSec, 0);
    for (let b = 0; b < bins; b++) {
      const timeline = ((b + 0.5) / bins) * durationSec;
      const local = timeline - offset + trimStart;
      if (local < trimStart || local > trimEnd) continue;
      const idx = Math.min(COARSE - 1, Math.max(0, Math.floor((local / bufDur) * COARSE)));
      out[b] = Math.max(out[b], coarse[idx] * gain);
    }
  }
  const max = Math.max(...out);
  return max > 0 ? out.map((v) => Math.round((v / max) * 100) / 100) : null;
}

// MIDI-only projects: density/velocity of notes across the longest clip.
export function computeMidiPeaks(clips, bins = PEAK_BINS) {
  const cs = arr(clips).filter((c) => c && arr(c.notes).length);
  if (!cs.length) return null;
  const length = Math.max(...cs.map((c) => Math.max(num(c.lengthBeats, 16), ...arr(c.notes).map((n) => num(n.startBeat, 0) + num(n.durationBeats, 0)))));
  if (!(length > 0)) return null;
  const out = new Array(bins).fill(0);
  for (const c of cs) for (const n of arr(c.notes)) {
    const s = Math.floor((num(n.startBeat, 0) / length) * bins);
    const e = Math.max(s, Math.ceil(((num(n.startBeat, 0) + num(n.durationBeats, 0.25)) / length) * bins) - 1);
    for (let b = Math.max(0, s); b <= Math.min(bins - 1, e); b++) out[b] = Math.max(out[b], num(n.velocity, 0.8));
  }
  const max = Math.max(...out);
  return max > 0 ? out.map((v) => Math.round((v / max) * 100) / 100) : null;
}

export function projectDuration(tracks) {
  return arr(tracks).reduce((m, t) => {
    if (!t || !t.buffer) return m;
    const dur = Math.max(0, num(t.trimEnd, 0) - num(t.trimStart, 0));
    return Math.max(m, num(t.offsetSec, 0) + dur);
  }, 0);
}

// ---------------------------------------------------------- deterministic art
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Bars (0.08..1) for a project's visual: real peaks when known, otherwise a
// deterministic shape from the project id (same id => same picture, always).
export function visualBars(summary, count = 32) {
  const s = summary || {};
  const real = Array.isArray(s.peaks) && s.peaks.length ? s.peaks : null;
  if (real && !s.isEmpty) {
    return Array.from({ length: count }, (_, i) => {
      const start = Math.floor((i / count) * real.length), end = Math.max(start + 1, Math.floor(((i + 1) / count) * real.length));
      return Math.max(0.08, Math.max(...real.slice(start, end)));
    });
  }
  if (s.isEmpty) return Array.from({ length: count }, () => 0.08);
  const rnd = mulberry32(fnv1a(String(s.id || s.name || 'x')));
  let prev = 0.5;
  return Array.from({ length: count }, () => { prev = Math.max(0.12, Math.min(1, prev * 0.55 + rnd() * 0.55)); return Math.round(prev * 100) / 100; });
}

// 1..8 -> picks one of the theme-aware --track-N colours
export function visualColorIndex(summary) {
  return (fnv1a(String((summary && (summary.id || summary.name)) || 'x')) % 8) + 1;
}

// -------------------------------------------------------------- formatting
export function formatRelativeTime(ts, now = Date.now()) {
  if (!Number.isFinite(ts) || ts <= 0) return 'Not saved yet';
  const sec = Math.round((now - ts) / 1000);
  if (sec < 0) return 'Just now';
  if (sec < 45) return 'Just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} h ago`;
  const day = Math.round(hr / 24);
  if (day === 1) return 'Yesterday';
  if (day < 14) return `${day} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

// Only facts that exist. Order: tracks, notes (MIDI-only), BPM, key, duration.
export function describeProject(s) {
  if (!s) return [];
  const facts = [];
  if (s.trackCount) facts.push(`${s.trackCount} ${s.trackCount === 1 ? 'track' : 'tracks'}`);
  if (!s.trackCount && s.noteCount) facts.push(`${s.noteCount} ${s.noteCount === 1 ? 'note' : 'notes'}`);
  if (!s.trackCount && !s.noteCount && s.drumSteps) facts.push('Drum pattern');
  if (!s.trackCount && !s.noteCount && !s.drumSteps && s.hasLyrics) facts.push('Lyrics');
  if (s.isEmpty) facts.push('Empty project');
  if (s.bpm) facts.push(`${s.bpm} BPM`);
  if (s.key) facts.push(s.key);
  const d = formatDuration(s.durationSec);
  if (d) facts.push(d);
  return facts;
}

// ------------------------------------------------------------ search / sort
const fold = (str) => String(str).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export const SORTS = ['recent', 'name', 'duration'];

export function filterAndSort(summaries, { query = '', sort = 'recent', favoritesOnly = false } = {}) {
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  let list = arr(summaries).filter((s) => s && (!favoritesOnly || s.favorite));
  if (tokens.length) list = list.filter((s) => { const hay = fold(`${s.name} ${s.key || ''} ${s.bpm || ''}`); return tokens.every((t) => hay.includes(t)); });
  const byRecent = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  const cmp = {
    recent: byRecent,
    name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || byRecent(a, b),
    duration: (a, b) => ((b.durationSec ?? -1) - (a.durationSec ?? -1)) || byRecent(a, b)
  }[SORTS.includes(sort) ? sort : 'recent'];
  return [...list].sort(cmp);
}

// ---------------------------------------------------------------- templates
// A template only sets state that already exists in ReelTape: BPM, which
// workspace tab to land in, and the MIDI Studio's starting instrument.
// (Podcast/spoken-word and other genre templates would need new functionality
// and are deliberately NOT offered — see REELTAPE_PROJECT_HUB_AUDIT.md.)
export const TEMPLATES = [
  { id: 'blank', label: 'Blank', description: 'A clean project. Opens the recorder at 100 BPM.', bpm: 100, tab: 'record', instrument: null },
  { id: 'songwriting', label: 'Songwriting', description: 'Opens Lyrics (with chords and karaoke timing) at 84 BPM.', bpm: 84, tab: 'lyrics', instrument: null },
  { id: 'beat', label: 'Beat', description: 'Opens the MIDI Studio with the drum machine and a bass instrument at 92 BPM.', bpm: 92, tab: 'midi', instrument: 'bass' },
  { id: 'keys', label: 'Keys & Melody', description: 'Opens the piano roll with the virtual synth at 100 BPM.', bpm: 100, tab: 'midi', instrument: 'synth' }
];
export const getTemplate = (id) => TEMPLATES.find((t) => t.id === id) || TEMPLATES[0];

// Which workspace tab to land in when opening a project (factual, no guessing).
export function pickLandingTab(s) {
  if (!s || s.isEmpty) return 'record';
  if (s.trackCount) return 'mixer';
  if (s.noteCount || s.drumSteps || s.sampler) return 'midi';
  if (s.hasLyrics) return 'lyrics';
  return 'record';
}

// ------------------------------------------------------------ validation
// Structural check before a stored/imported record is handed to the workspace.
export function validateProjectRecord(p) {
  if (!isObj(p)) return { ok: false, reason: 'The project data is missing.' };
  if (typeof p.id !== 'string' || !p.id) return { ok: false, reason: 'The project has no identifier.' };
  if (p.tracks !== undefined && !Array.isArray(p.tracks)) return { ok: false, reason: 'The track list is damaged.' };
  if (p.audio !== undefined && !Array.isArray(p.audio)) return { ok: false, reason: 'The audio data table is damaged.' };
  if (p.midi !== undefined && p.midi !== null && !isObj(p.midi)) return { ok: false, reason: 'The MIDI data is damaged.' };
  if (p.buses !== undefined && !Array.isArray(p.buses)) return { ok: false, reason: 'The bus list is damaged.' };
  return { ok: true, reason: null };
}
