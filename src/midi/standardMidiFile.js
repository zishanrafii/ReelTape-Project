// Standard MIDI File (SMF) Type 0/1 codec. Timing is represented as beats in
// ReelTape; this module converts to/from SMF ticks without changing the app UI.
const asBytes = (input) => input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;
const readU16 = (b, i) => (b[i] << 8) | b[i + 1];
const readU32 = (b, i) => (b[i] * 0x1000000) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));
function vlq(value) {
  let v = Math.max(0, Math.floor(value)); const out = [v & 0x7f];
  while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
  return out;
}
function readVlq(bytes, state, end) {
  let value = 0, count = 0;
  while (state.i < end && count++ < 4) { const b = bytes[state.i++]; value = (value << 7) | (b & 0x7f); if (!(b & 0x80)) return value; }
  throw new Error('Malformed MIDI: invalid variable-length quantity.');
}
function chunk(id, data) { return [...id].map((c) => c.charCodeAt(0)).concat([(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255], data); }
function pushMeta(out, type, data) { out.push(0xff, type, ...vlq(data.length), ...data); }

export function exportStandardMidiFile({ clips = [], format = 1, ppq = 480, bpm = 120, timeSignature = [4, 4], title = '' } = {}) {
  if (![0, 1].includes(format)) throw new Error('Only MIDI Type 0 and Type 1 are supported.');
  if (!Number.isInteger(ppq) || ppq < 24 || ppq > 0x7fff) throw new Error('PPQ must be an integer between 24 and 32767.');
  const list = clips.filter((c) => c && Array.isArray(c.notes));
  const tracks = [];
  const tempoUs = Math.round(60000000 / Math.max(20, Math.min(400, Number(bpm) || 120)));
  const [numerator, denominator] = timeSignature;
  const meta = [];
  if (String(title).trim()) { const titleBytes = [...new TextEncoder().encode(String(title).trim().slice(0, 240))]; meta.push(0); pushMeta(meta, 0x03, titleBytes); }
  meta.push(0); pushMeta(meta, 0x51, [(tempoUs >>> 16) & 255, (tempoUs >>> 8) & 255, tempoUs & 255]);
  const dd = Math.max(0, Math.round(Math.log2(Math.max(1, denominator))));
  meta.push(0); pushMeta(meta, 0x58, [Math.max(1, Math.min(255, numerator | 0)), dd, 24, 8]);
  meta.push(0); pushMeta(meta, 0x2f, []);
  tracks.push(chunk('MTrk', meta));
  for (const clip of list) {
    const events = [];
    const trackName = String(clip.name || 'MIDI Track').trim().slice(0, 240);
    if (trackName && format === 1) { const nameBytes = [...new TextEncoder().encode(trackName)]; events.push({ tick: 0, order: 0, bytes: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] }); }
    const channelDefault = Math.max(0, Math.min(15, clip.channel | 0));
    if (Number.isInteger(clip.metadata?.program)) events.push({ tick: 0, order: 0, bytes: [0xc0 | channelDefault, Math.max(0, Math.min(127, clip.metadata.program))] });
    (clip.notes || []).forEach((n) => {
      const ch = Math.max(0, Math.min(15, Number.isInteger(n.channel) ? n.channel : channelDefault));
      const start = Math.max(0, Math.round((Number(n.startBeat) || 0) * ppq));
      const end = Math.max(start + 1, Math.round(((Number(n.startBeat) || 0) + Math.max(0.001, Number(n.durationBeats) || 0.5)) * ppq));
      const pitch = Math.max(0, Math.min(127, Math.round(n.pitch)));
      const velocityValue = Number(n.velocity);
      const velocity = Math.max(1, Math.min(127, Math.round((Number.isFinite(velocityValue) ? velocityValue : 0.9) * 127)));
      events.push({ tick: start, order: 2, bytes: [0x90 | ch, pitch, velocity] });
      events.push({ tick: end, order: 1, bytes: [0x80 | ch, pitch, 0] });
    });
    (clip.metadata?.controllers || []).forEach((cc) => {
      const tick = Math.max(0, Math.round((Number(cc.beat) || 0) * ppq));
      events.push({ tick, order: 0, bytes: [0xb0 | Math.max(0, Math.min(15, cc.channel ?? channelDefault)), Math.max(0, Math.min(127, cc.controller | 0)), Math.max(0, Math.min(127, cc.value | 0))] });
    });
    (clip.metadata?.pitchBends || []).forEach((bend) => {
      const tick = Math.max(0, Math.round((Number(bend.beat) || 0) * ppq));
      const value = Math.max(0, Math.min(16383, Math.round((Number(bend.value) || 0) + 8192)));
      events.push({ tick, order: 0, bytes: [0xe0 | Math.max(0, Math.min(15, bend.channel ?? channelDefault)), value & 0x7f, (value >> 7) & 0x7f] });
    });
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const data = []; let previous = 0;
    for (const e of events) { data.push(...vlq(e.tick - previous), ...e.bytes); previous = e.tick; }
    data.push(0, 0xff, 0x2f, 0);
    tracks.push(chunk('MTrk', data));
  }
  const outputTracks = format === 0 ? [mergeTrackChunks(tracks)] : tracks;
  const header = chunk('MThd', [0, format, (outputTracks.length >>> 8) & 255, outputTracks.length & 255, (ppq >>> 8) & 255, ppq & 255]);
  const all = [...header, ...outputTracks.flat()];
  return new Uint8Array(all).buffer;
}

function mergeTrackChunks(chunks) {
  // Type 0 uses a single track; merge absolute-tick event streams.
  const streams = chunks.map((c) => c.slice(8, 8 + readU32(new Uint8Array(c), 4)));
  // Parse raw events to absolute ticks then merge while preserving stable ordering.
  const events = [];
  streams.forEach((bytes, trackIndex) => {
    const b = Uint8Array.from(bytes), st = { i: 0 }, end = b.length; let tick = 0, running = 0;
    while (st.i < end) {
      tick += readVlq(b, st, end); let status = b[st.i++];
      if (status < 0x80) { st.i--; status = running; } else if (status < 0xf0) running = status;
      if (status === 0xff) { const type = b[st.i++], len = readVlq(b, st, end), data = Array.from(b.subarray(st.i, st.i + len)); st.i += len; if (type !== 0x2f) events.push({ tick, trackIndex, bytes: [0xff, type, ...vlq(len), ...data] }); if (type === 0x2f) break; }
      else { const kind = status & 0xf0, size = kind === 0xc0 || kind === 0xd0 ? 1 : 2; const data = Array.from(b.subarray(st.i, st.i + size)); st.i += size; events.push({ tick, trackIndex, bytes: [status, ...data] }); }
    }
  });
  events.sort((a, b) => a.tick - b.tick || a.trackIndex - b.trackIndex);
  const out = []; let prev = 0;
  for (const e of events) { out.push(...vlq(e.tick - prev), ...e.bytes); prev = e.tick; }
  out.push(0, 0xff, 0x2f, 0);
  return chunk('MTrk', out);
}

export function importStandardMidiFile(input) {
  const bytes = asBytes(input);
  if (!bytes || bytes.length < 14 || ascii(bytes, 0, 4) !== 'MThd') throw new Error('Invalid MIDI file: missing MThd header.');
  const headerLength = readU32(bytes, 4);
  if (headerLength < 6 || 8 + headerLength > bytes.length) throw new Error('Invalid MIDI file: truncated header.');
  const format = readU16(bytes, 8), trackCount = readU16(bytes, 10), division = readU16(bytes, 12);
  if (format > 1) throw new Error(`Unsupported MIDI format ${format}; Type 0 and Type 1 are supported.`);
  if (!division || (division & 0x8000)) throw new Error('SMPTE-timed MIDI files are not supported; PPQ timing is required.');
  const ppq = division, warnings = [], clips = [];
  let offset = 8 + headerLength, tempo = 500000, timeSignature = [4, 4];
  for (let trackIndex = 0; trackIndex < trackCount; trackIndex++) {
    if (offset + 8 > bytes.length || ascii(bytes, offset, 4) !== 'MTrk') throw new Error(`Invalid MIDI file: missing track ${trackIndex + 1}.`);
    const length = readU32(bytes, offset + 4), start = offset + 8, end = start + length;
    if (end > bytes.length) throw new Error(`Invalid MIDI file: track ${trackIndex + 1} is truncated.`);
    const state = { i: start }; let tick = 0, running = 0;
    const byChannel = new Map(); let trackName = '';
    const getClip = (channel) => {
      if (!byChannel.has(channel)) byChannel.set(channel, { id: undefined, name: trackName || `MIDI Track ${trackIndex + 1} Ch ${channel + 1}`,  instrument: 'synth', channel, notes: [], lengthBeats: 16, metadata: { controllers: [] } });
      return byChannel.get(channel);
    };
    const open = new Map();
    while (state.i < end) {
      tick += readVlq(bytes, state, end);
      let status = bytes[state.i++];
      if (status < 0x80) { state.i--; if (!running) throw new Error(`Malformed MIDI: running status without prior channel event (track ${trackIndex + 1}, byte ${state.i - 1}, status ${status}).`); status = running; }
      else if (status < 0xf0) running = status;
      if (status === 0xff) {
        running = 0;
        if (state.i >= end) throw new Error('Malformed MIDI: incomplete meta event.');
        const type = bytes[state.i++], size = readVlq(bytes, state, end);
        if (state.i + size > end) throw new Error('Malformed MIDI: truncated meta event.');
        const data = bytes.subarray(state.i, state.i + size); state.i += size;
        if (type === 0x51 && size === 3) tempo = (data[0] << 16) | (data[1] << 8) | data[2];
        else if (type === 0x58 && size >= 2) timeSignature = [data[0], 2 ** data[1]];
        else if (type === 0x03) { trackName = new TextDecoder().decode(data); if (byChannel.size) [...byChannel.values()].forEach((c) => { c.name = trackName; }); }
        else if (![0x2f, 0x00, 0x01, 0x02, 0x06, 0x07].includes(type)) warnings.push(`Track ${trackIndex + 1}: meta event 0x${type.toString(16)} was not preserved.`);
        if (type === 0x2f) break;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        const size = readVlq(bytes, state, end);
        if (state.i + size > end) throw new Error('Malformed MIDI: truncated SysEx event.');
        state.i += size; warnings.push(`Track ${trackIndex + 1}: SysEx event was skipped.`); running = 0; continue;
      }
      if (status >= 0xf0) throw new Error(`Malformed MIDI: unsupported system status 0x${status.toString(16)}.`);
      const kind = status & 0xf0, channel = status & 0x0f, dataLength = kind === 0xc0 || kind === 0xd0 ? 1 : 2;
      if (state.i + dataLength > end) throw new Error('Malformed MIDI: truncated channel event.');
      const a = bytes[state.i++], b = dataLength === 2 ? bytes[state.i++] : 0;
      const beat = tick / ppq;
      if (kind === 0x90 && b > 0) {
        const key = `${channel}:${a}`; if (!open.has(key)) open.set(key, []);
        open.get(key).push({ pitch: a, velocity: b / 127, startBeat: beat, channel });
      } else if (kind === 0x80 || (kind === 0x90 && b === 0)) {
        const key = `${channel}:${a}`, queue = open.get(key), pending = queue && queue.shift();
        if (pending) getClip(channel).notes.push({ ...pending, durationBeats: Math.max(0.015625, beat - pending.startBeat) });
      } else if (kind === 0xb0) getClip(channel).metadata.controllers.push({ beat, channel, controller: a, value: b });
      else if (kind === 0xc0) getClip(channel).metadata.program = a;
      else if (kind === 0xe0) {
        const clip = getClip(channel);
        if (!clip.metadata.pitchBends) clip.metadata.pitchBends = [];
        clip.metadata.pitchBends.push({ beat, channel, value: ((b << 7) | a) - 8192 });
      }
      else if (![0xa0, 0xd0].includes(kind)) warnings.push(`Track ${trackIndex + 1}: unsupported event 0x${kind.toString(16)} was skipped.`);
    }
    for (const [key, queue] of open) if (queue.length) warnings.push(`Track ${trackIndex + 1}: ${queue.length} unterminated note(s) on ${key} were ignored.`);
    byChannel.forEach((clip) => { clip.lengthBeats = Math.max(16, ...clip.notes.map((n) => n.startBeat + n.durationBeats)); clips.push(clip); });
    offset = end;
  }
  if (offset < bytes.length) warnings.push('Trailing bytes after the declared MIDI tracks were ignored.');
  return { format, ppq, bpm: 60000000 / tempo, timeSignature, clips, warnings };
}
