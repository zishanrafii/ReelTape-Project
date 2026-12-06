// Beat-based MIDI clip model. Existing fields and JSON shape remain compatible;
// newer MIDI channel/controller metadata is additive and optional.
let _noteCounter = 0;
function nextNoteId() {
  _noteCounter += 1;
  return `note_${Date.now().toString(36)}_${_noteCounter.toString(36)}`;
}
const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v)));

export class MidiClip {
  constructor({ id, name = 'MIDI Clip', instrument = 'synth', color = '#6FA8DC', channel = 0, metadata = {} } = {}) {
    this.id = id || `midiclip_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
    this.name = name;
    this.instrument = instrument;
    this.color = color;
    this.channel = clamp(Math.round(channel), 0, 15);
    this.metadata = metadata && typeof metadata === 'object' ? { ...metadata } : {};
    this.notes = [];
    this.lengthBeats = 16;
  }

  addNote({ id, pitch, velocity = 0.9, startBeat, durationBeats = 0.5, channel = this.channel, expression, ...extra }) {
    const note = {
      id: id || nextNoteId(), pitch: Math.round(clamp(pitch, 0, 127)),
      velocity: clamp(velocity, 0, 1), startBeat: Math.max(0, Number(startBeat) || 0),
      durationBeats: Math.max(0.015625, Number(durationBeats) || 0.5),
      channel: Math.round(clamp(channel, 0, 15)),
      ...(expression && typeof expression === 'object' ? { expression: { ...expression } } : {}),
      ...extra
    };
    this.notes.push(note);
    return note;
  }

  removeNote(noteId) { const before = this.notes.length; this.notes = this.notes.filter((n) => n.id !== noteId); return this.notes.length !== before; }
  updateNote(noteId, patch) {
    const n = this.notes.find((item) => item.id === noteId);
    if (!n || !patch || typeof patch !== 'object') return n;
    const safe = { ...patch };
    if ('pitch' in safe) safe.pitch = Math.round(clamp(safe.pitch, 0, 127));
    if ('velocity' in safe) safe.velocity = clamp(safe.velocity, 0, 1);
    if ('startBeat' in safe) safe.startBeat = Math.max(0, Number(safe.startBeat) || 0);
    if ('durationBeats' in safe) safe.durationBeats = Math.max(0.015625, Number(safe.durationBeats) || 0.015625);
    if ('channel' in safe) safe.channel = Math.round(clamp(safe.channel, 0, 15));
    Object.assign(n, safe);
    return n;
  }
  clearNotes() { this.notes = []; }

  quantize(grid = 0.25, strength = 1) {
    const step = Math.max(0.015625, Number(grid) || 0.25);
    const amount = clamp(strength, 0, 1);
    this.notes.forEach((n) => { n.startBeat = Math.max(0, n.startBeat + (Math.round(n.startBeat / step) * step - n.startBeat) * amount); });
    return this;
  }
  humanize({ timing = 0.03, velocity = 0.06, random = Math.random } = {}) {
    const t = Math.max(0, Number(timing) || 0), v = Math.max(0, Number(velocity) || 0);
    this.notes.forEach((n) => {
      n.startBeat = Math.max(0, n.startBeat + (random() * 2 - 1) * t);
      n.velocity = clamp(n.velocity + (random() * 2 - 1) * v, 0, 1);
    });
    return this;
  }
  transpose(semitones) {
    const delta = Math.round(Number(semitones) || 0);
    this.notes.forEach((n) => { n.pitch = Math.round(clamp(n.pitch + delta, 0, 127)); });
    return this;
  }
  duplicate(offsetBeats = this.lengthBeats) {
    const copy = new MidiClip({ name: `${this.name} Copy`, instrument: this.instrument, color: this.color, channel: this.channel, metadata: this.metadata });
    copy.lengthBeats = this.lengthBeats;
    this.notes.forEach((n) => copy.addNote({ ...n, id: undefined, startBeat: n.startBeat + offsetBeats }));
    return copy;
  }
  splitAt(beat) {
    const split = Math.max(0, Number(beat) || 0);
    const left = new MidiClip({ name: `${this.name} A`, instrument: this.instrument, color: this.color, channel: this.channel, metadata: this.metadata });
    const right = new MidiClip({ name: `${this.name} B`, instrument: this.instrument, color: this.color, channel: this.channel, metadata: this.metadata });
    left.lengthBeats = Math.max(1, split); right.lengthBeats = Math.max(1, this.lengthBeats - split);
    this.notes.forEach((n) => {
      const end = n.startBeat + n.durationBeats;
      if (n.startBeat < split) left.addNote({ ...n, id: undefined, durationBeats: Math.max(0.015625, Math.min(end, split) - n.startBeat) });
      if (end > split) right.addNote({ ...n, id: undefined, startBeat: Math.max(0, n.startBeat - split), durationBeats: end - Math.max(n.startBeat, split) });
    });
    return [left, right];
  }

  get durationBeatsTotal() { return this.notes.reduce((max, n) => Math.max(max, n.startBeat + n.durationBeats), this.lengthBeats); }
  toJSON() { return { id: this.id, name: this.name, instrument: this.instrument, color: this.color, channel: this.channel, metadata: this.metadata, notes: this.notes, lengthBeats: this.lengthBeats }; }
  static fromJSON(json = {}) {
    const clip = new MidiClip({ id: json.id, name: json.name, instrument: json.instrument, color: json.color, channel: json.channel, metadata: json.metadata });
    clip.notes = Array.isArray(json.notes) ? json.notes.map((n, index) => ({
      ...n, id: n && n.id ? n.id : `note_import_${Date.now().toString(36)}_${index.toString(36)}`,
      channel: Math.round(clamp(n?.channel ?? clip.channel, 0, 15))
    })) : [];
    clip.lengthBeats = Math.max(1, Number(json.lengthBeats) || 16);
    return clip;
  }
}
