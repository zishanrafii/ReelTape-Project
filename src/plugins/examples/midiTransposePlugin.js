export const midiTransposePlugin = {
  id: 'midi-transpose-processor', type: 'midiProcessor', name: 'Octave Transpose', version: '1.0.0',
  author: 'ReelTape examples', category: 'MIDI', builtin: true, enabledByDefault: false,
  description: 'Raises or lowers MIDI note pitches by one octave while preserving timing and velocity.',
  processNotes(notes, context = {}) {
    const semitones = Number.isFinite(context.semitones) ? context.semitones : 12;
    return notes.map((note) => ({ ...note, pitch: Math.max(0, Math.min(127, note.pitch + semitones)) }));
  }
};
