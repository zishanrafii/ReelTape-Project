// src/midi/midiClip.js
// Data model for one MIDI clip: a named, timed collection of notes plus
// which instrument preset (or sampler) it plays through. Positions are in
// beats (not seconds) so the clip automatically follows tempo changes,
// same philosophy as the existing bars/beats ruler in timeline/ruler.js.

let _noteCounter = 0;
function nextNoteId() {
  _noteCounter += 1;
  return `note_${Date.now().toString(36)}_${_noteCounter.toString(36)}`;
}

export class MidiClip {
  constructor({ id, name = 'MIDI Clip', instrument = 'synth', color = '#6FA8DC' } = {}) {
    this.id = id || `midiclip_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
    this.name = name;
    this.instrument = instrument; // key into INSTRUMENT_PRESETS, or 'sampler'
    this.color = color;
    this.notes = []; // { id, pitch(0-127), velocity(0-1), startBeat, durationBeats }
    this.lengthBeats = 16; // clip/loop length shown in the piano roll grid
  }

  addNote({ pitch, velocity = 0.9, startBeat, durationBeats = 0.5 }) {
    const note = { id: nextNoteId(), pitch, velocity, startBeat, durationBeats };
    this.notes.push(note);
    return note;
  }

  removeNote(noteId) {
    this.notes = this.notes.filter((n) => n.id !== noteId);
  }

  updateNote(noteId, patch) {
    const n = this.notes.find((n) => n.id === noteId);
    if (n) Object.assign(n, patch);
    return n;
  }

  clearNotes() { this.notes = []; }

  get durationBeatsTotal() {
    return this.notes.reduce((max, n) => Math.max(max, n.startBeat + n.durationBeats), this.lengthBeats);
  }

  toJSON() {
    return {
      id: this.id, name: this.name, instrument: this.instrument, color: this.color,
      notes: this.notes, lengthBeats: this.lengthBeats
    };
  }

  static fromJSON(json) {
    const clip = new MidiClip({ id: json.id, name: json.name, instrument: json.instrument, color: json.color });
    clip.notes = Array.isArray(json.notes) ? json.notes : [];
    clip.lengthBeats = json.lengthBeats || 16;
    return clip;
  }
}
