import { exportMixdown } from './exportManager.js';
import { ZipWriter } from './zipWriter.js';
import { buildEffectChain } from '../effects/index.js';

const DEFAULT_TEMPLATE = '{project}_{stem}';
const safePart = (value) => String(value || 'stem').normalize('NFKD').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'stem';

export function sanitizeStemFilename(value, formatId, used = new Set()) {
  const base = safePart(value).replace(/\.+$/g, '') || 'stem';
  let filename = `${base}.${formatId}`;
  let suffix = 2;
  while (used.has(filename.toLowerCase())) filename = `${base}_${suffix++}.${formatId}`;
  used.add(filename.toLowerCase());
  return filename;
}

export function formatStemName(template, { project = 'Project', stem = 'Stem', type = 'track', index = 1 } = {}) {
  const tokens = { project: safePart(project), stem: safePart(stem), type: safePart(type), index: String(index).padStart(2, '0') };
  const expanded = String(template || DEFAULT_TEMPLATE).replace(/\{(project|stem|type|index)\}/gi, (_, key) => tokens[key.toLowerCase()]);
  return safePart(expanded);
}

export function validateStemRegion(region = {}) {
  const start = region.startSec == null || region.startSec === '' ? 0 : Number(region.startSec);
  const end = region.endSec == null || region.endSec === '' ? null : Number(region.endSec);
  if (!Number.isFinite(start) || start < 0) throw new RangeError('Stem region start must be zero or a positive number of seconds.');
  if (end !== null && (!Number.isFinite(end) || end <= start)) throw new RangeError('Stem region end must be greater than its start.');
  return { startSec: start, endSec: end };
}

export function buildStemJobs({ tracks = [], buses = [], categories = {}, selectedTrackIds = null, includeTrackStems = true, includeGroupBusStems = false, includeInstrumentStem = false, includeVocalStem = false } = {}) {
  const selected = selectedTrackIds == null ? null : new Set(selectedTrackIds);
  const usable = tracks.filter((track) => track?.buffer && (!selected || selected.has(track.id)));
  const jobs = [];
  if (includeTrackStems) usable.forEach((track) => jobs.push({ type: 'track', name: track.name || 'Track', tracks: [track], trackId: track.id }));
  if (includeGroupBusStems) {
    for (const bus of buses.filter((item) => item?.type === 'group')) {
      const members = usable.filter((track) => track.busId === bus.id);
      if (members.length) jobs.push({ type: 'group', name: bus.name || 'Group', bus, tracks: members });
    }
  }
  const categoryFor = (track) => categories[track.id] || track.stemCategory || 'other';
  for (const [enabled, category, label] of [[includeInstrumentStem, 'instrument', 'Instrument'], [includeVocalStem, 'vocal', 'Vocal']]) {
    if (!enabled) continue;
    const members = usable.filter((track) => categoryFor(track) === category);
    if (members.length) jobs.push({ type: category, name: label, tracks: members });
  }
  if (!jobs.length) throw new Error('Choose at least one stem export type and select tracks with audio.');
  return jobs;
}

function scheduleAutomation(lane, param, baseValue, startSec, endSec, durationSec) {
  if (lane?.scheduleOnParam) {
    lane.scheduleOnParam(param, 0, startSec, baseValue);
    return;
  }
  param.setValueAtTime(baseValue, 0);
}

async function renderStemJob(job, ctx, region) {
  const sampleRate = ctx?.sampleRate || job.tracks[0]?.buffer?.sampleRate || 44100;
  const timelineStart = region.startSec;
  const inferredEnd = Math.max(...job.tracks.map((track) => (track.offsetSec || 0) + track.duration));
  const timelineEnd = region.endSec == null ? inferredEnd : region.endSec;
  if (timelineEnd <= timelineStart || !job.tracks.some((track) => Math.min(timelineEnd, (track.offsetSec || 0) + track.duration) > Math.max(timelineStart, track.offsetSec || 0))) {
    throw new RangeError(`Stem "${job.name}" has no audio in the selected region.`);
  }
  const length = Math.max(1, Math.ceil((timelineEnd - timelineStart) * sampleRate));
  const offline = new OfflineAudioContext(2, length, sampleRate);
  const master = offline.createGain(); master.connect(offline.destination);
  let groupBus = null;
  if (job.type === 'group' && job.bus) {
    const input = offline.createGain();
    const chain = await buildEffectChain(offline, job.bus.inserts || []);
    const gain = offline.createGain();
    if (chain.input) { input.connect(chain.input); chain.output.connect(gain); }
    else input.connect(gain);
    gain.connect(master);
    gain.gain.value = job.bus.muted ? 0 : Number(job.bus.gainValue ?? 1);
    scheduleAutomation(job.bus.volumeAutomation, gain.gain, gain.gain.value, timelineStart, timelineEnd, timelineEnd - timelineStart);
    groupBus = input;
  }
  for (const track of job.tracks) {
    if (!track.buffer || track.muted) continue;
    const clipStart = Number(track.offsetSec || 0);
    const clipEnd = clipStart + track.duration;
    const start = Math.max(timelineStart, clipStart);
    const end = Math.min(timelineEnd, clipEnd);
    if (end <= start) continue;
    const trimmed = track.renderTrimmedBuffer(offline);
    if (!trimmed?.length) continue;
    const source = offline.createBufferSource(); source.buffer = trimmed;
    const inputGain = offline.createGain(); inputGain.gain.value = Number(track.inputGain ?? 1);
    const chain = await buildEffectChain(offline, track.inserts || []);
    const fader = offline.createGain(); fader.gain.value = Number(track.gain ?? 1);
    const pan = offline.createStereoPanner(); pan.pan.value = Number(track.pan ?? 0);
    const output = offline.createGain(); output.gain.value = Number(track.outputGain ?? 1);
    source.connect(inputGain);
    if (chain.input) { inputGain.connect(chain.input); chain.output.connect(fader); }
    else inputGain.connect(fader);
    fader.connect(pan).connect(output);
    output.connect(groupBus || master);
    scheduleAutomation(track.volumeAutomation, fader.gain, fader.gain.value, timelineStart, timelineEnd, timelineEnd - timelineStart);
    scheduleAutomation(track.panAutomation, pan.pan, pan.pan.value, timelineStart, timelineEnd, timelineEnd - timelineStart);
    const sourceOffset = Math.max(0, start - clipStart);
    const destinationOffset = Math.max(0, start - timelineStart);
    const available = Math.min(end - start, trimmed.duration - sourceOffset);
    if (available > 0) source.start(destinationOffset, sourceOffset, available);
  }
  return offline.startRendering();
}

// Exports a selected batch of independently rendered stems into one ZIP.
// Track and group processing is rendered offline; this does not perform AI source separation.
export async function exportStemsZip(tracks, formatId, ctx, options = {}) {
  const {
    buses = [], projectName = 'Project', selectedTrackIds = null,
    includeTrackStems = true, includeGroupBusStems = false,
    includeInstrumentStem = false, includeVocalStem = false,
    categories = {}, region = {}, namingTemplate = DEFAULT_TEMPLATE,
    onProgress
  } = options;
  const normalizedRegion = validateStemRegion(region);
  const jobs = buildStemJobs({ tracks, buses, categories, selectedTrackIds, includeTrackStems, includeGroupBusStems, includeInstrumentStem, includeVocalStem });
  const zip = new ZipWriter();
  const usedNames = new Set();
  let completed = 0;
  for (const job of jobs) {
    const rendered = await renderStemJob(job, ctx, normalizedRegion);
    const blob = await exportMixdown(rendered, formatId, ctx, options.audioOptions || {});
    const base = formatStemName(namingTemplate, { project: projectName, stem: job.name, type: job.type, index: completed + 1 });
    zip.addFile(sanitizeStemFilename(base, formatId, usedNames), await blob.arrayBuffer());
    completed++;
    onProgress?.(completed, jobs.length);
  }
  return zip.toBlob();
}
