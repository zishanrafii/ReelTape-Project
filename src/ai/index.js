// Phase 5 — AI Studio registry.
//
// Every entry has the same shape, so ui/aiStudio.js can render the whole
// panel generically (same idea as effects/index.js's EFFECT_REGISTRY
// driving the generic FX rack UI):
//
//   {
//     label, category, description, status: 'ready' | 'placeholder',
//     input, output,           // human-readable contract strings
//     method,                  // set on the result, not here, but documented per-tool
//     run(audioBuffer, opts?) => Promise<result>
//   }
//
// 'ready' tools do real signal analysis/processing right now (see each
// file's header comment for exactly what algorithm and its limits).
// 'placeholder' tools are honest stubs: they do not touch the audio and
// return { available: false, reason, requiresModel } — see placeholders.js.
import { detectBpm } from './bpmDetection.js';
import { detectKey } from './keyDetection.js';
import { detectChords } from './chordDetection.js';
import { autoMaster } from './autoMastering.js';
import { AI_PLACEHOLDERS } from './placeholders.js';
import { detectSilence, adaptiveNoiseGate, repairClicks, suggestMixImprovements } from './audioTools.js';
import { removeDcOffset, vocalEnhancement, deEss, analyzeVocalPitch, analyzeVocalTiming, detectBreaths } from './vocalStudio.js';
import { transcribeAudioToMidi } from './audioToMidi.js';
import { transcribePolyphonicAudioToMidi } from './polyphonicAudioToMidi.js';
import { separateHarmonicPercussive } from './harmonicPercussive.js';
import { correctVocalPitch, createVocalDoubler, createVocalHarmony } from './vocalPitchCorrection.js';
import { separateStemsRemote, isolateVoiceRemote } from './remoteStems.js';

export const AI_REGISTRY = {
  bpmDetection: {
    label: 'BPM Detection',
    category: 'Analysis',
    description: 'Estimates tempo from the audio\'s energy envelope.',
    status: 'ready',
    input: 'AudioBuffer',
    output: '{ bpm, method }',
    run: detectBpm
  },
  keyDetection: {
    label: 'Key Detection',
    category: 'Analysis',
    description: 'Estimates musical key using chroma + Krumhansl-Schmuckler key-profile matching.',
    status: 'ready',
    input: 'AudioBuffer',
    output: '{ key, confidence, alternatives, method }',
    run: detectKey
  },
  chordDetection: {
    label: 'Chord Detection',
    category: 'Analysis',
    description: 'Estimates a chord progression by matching windowed chroma against major/minor triad templates.',
    status: 'ready',
    input: 'AudioBuffer',
    output: '{ progression: [{chord, startSec, endSec}], method }',
    run: detectChords
  },
  autoMastering: {
    label: 'Auto Mastering',
    category: 'Mastering',
    description: 'Rule-based mastering chain (highpass, gentle EQ, bus compressor, limiter) rendered offline.',
    status: 'ready',
    input: 'AudioBuffer + { targetCeilingDb? }',
    output: '{ buffer: AudioBuffer, before, after, method }',
    run: autoMaster
  },
  silenceDetection: {
    label: 'Silence Detection', category: 'Audio Cleanup',
    description: 'Finds quiet regions from frame-by-frame RMS measurements.', status: 'ready',
    input: 'AudioBuffer + threshold/minimum duration', output: '{ regions: [{ startSec, endSec, durationSec }] }', run: detectSilence
  },
  adaptiveNoiseGate: {
    label: 'Adaptive Noise Gate', category: 'Audio Cleanup',
    description: 'Reduces low-level room noise with a gentle adaptive downward expander (local DSP; not neural denoising).', status: 'ready',
    input: 'AudioBuffer', output: '{ buffer: AudioBuffer, method, settings }', run: adaptiveNoiseGate
  },
  clickRepair: {
    label: 'Click Repair', category: 'Audio Cleanup',
    description: 'Detects isolated single-sample impulses and interpolates neighboring samples.', status: 'ready',
    input: 'AudioBuffer', output: '{ buffer: AudioBuffer, repairedSamples, method }', run: repairClicks
  },
  dcOffsetRemoval: { label: 'DC Offset Removal', category: 'Restoration', description: 'Removes measured per-channel DC bias without changing clip length.', status: 'ready', input: 'AudioBuffer', output: '{ buffer, offsets }', run: removeDcOffset },
  vocalEnhancementLocal: { label: 'Vocal Enhancement (Local DSP)', category: 'Vocal Studio', description: 'High-pass filtering, presence emphasis and gentle envelope compression. Not a neural voice model.', status: 'ready', input: 'AudioBuffer + optional processing settings', output: '{ buffer, before, after, settings }', run: vocalEnhancement },
  deEsser: { label: 'De-Esser', category: 'Vocal Studio', description: 'Reduces high-band sibilance using an envelope-controlled split-band processor.', status: 'ready', input: 'AudioBuffer + threshold/reduction settings', output: '{ buffer, settings }', run: deEss },
  vocalPitchAnalysis: { label: 'Vocal Pitch Analysis', category: 'Vocal Studio', description: 'Estimates monophonic vocal pitch frames and note summaries using normalized autocorrelation.', status: 'ready', input: 'AudioBuffer', output: '{ frames, voicedFrames, noteSummary }', run: analyzeVocalPitch },
  vocalTimingAnalysis: { label: 'Vocal Timing Analysis', category: 'Vocal Studio', description: 'Segments vocal activity into phrase regions using frame-RMS analysis.', status: 'ready', input: 'AudioBuffer', output: '{ phrases, phraseCount }', run: analyzeVocalTiming },
  breathDetection: { label: 'Breath / Short Activity Candidates', category: 'Vocal Studio', description: 'Flags short low-level activity regions for manual breath review; not semantic breath recognition.', status: 'ready', input: 'AudioBuffer', output: '{ candidates, count }', run: detectBreaths },
  audioToMidi: {
    label: 'Audio-to-MIDI (Monophonic)', category: 'Audio-to-MIDI',
    description: 'Transcribes a single prominent melody into an editable MIDI clip using local pitch tracking. Not polyphonic transcription.',
    status: 'ready', input: 'AudioBuffer + { bpm? }', output: '{ clip: MidiClip, noteCount, bpm, method }', run: transcribeAudioToMidi
  },
  harmonicPercussiveSplit: {
    label: 'Harmonic / Percussive Split (HPSS)', category: 'Separation',
    description: 'Creates approximate harmonic and percussive components using STFT median-filter masks. Not six-way AI stem separation.',
    status: 'ready', input: 'AudioBuffer', output: '{ harmonic: AudioBuffer, percussive: AudioBuffer, method }', run: separateHarmonicPercussive
  },
  polyphonicAudioToMidi: {
    label: 'Audio-to-MIDI (Polyphonic DSP)', category: 'Audio-to-MIDI',
    description: 'Finds simultaneous stable spectral pitches and proposes editable MIDI notes using local FFT analysis; not a neural transcription model.',
    status: 'ready', input: 'AudioBuffer + { bpm?, minHz?, maxHz? }', output: '{ clip: MidiClip, noteCount, bpm, method }', run: transcribePolyphonicAudioToMidi
  },
  mixAssistant: {
    label: 'Mix Assistant', category: 'Mixing Assistant',
    description: 'Measures peak, RMS, clipping and DC offset, then gives transparent mix recommendations.', status: 'ready',
    input: 'AudioBuffer', output: '{ metrics, suggestions, method }', run: suggestMixImprovements
  },
  ...AI_PLACEHOLDERS,
  vocalPitchCorrection: {
    label: 'Vocal Pitch Correction (Local)', category: 'Vocal Studio',
    description: 'Corrects a monophonic lead vocal toward a selected key/scale with adjustable correction strength. Runs locally; no API or model required.',
    status: 'ready', input: 'AudioBuffer + { key, scale, amount }', output: '{ buffer, correctedFrames, averageCorrectionCents, before, after }', run: correctVocalPitch
  },
  vocalDoublerLocal: {
    label: 'Vocal Doubler (Local)', category: 'Vocal Studio',
    description: 'Creates a stereo-width vocal double using modulated short delays. This is a DSP effect, not a separately generated human performance.',
    status: 'ready', input: 'AudioBuffer + optional doubler settings', output: '{ buffer, settings, method }', run: createVocalDoubler
  },
  vocalHarmonyLocal: {
    label: 'Vocal Harmony Layer (Local)', category: 'Vocal Studio',
    description: 'Creates a fixed-interval harmony layer from an isolated monophonic vocal using local pitch shifting. Not voice synthesis or polyphonic harmony generation.',
    status: 'ready', input: 'AudioBuffer + { semitones, mix }', output: '{ buffer, harmonyBuffer, semitones, method }', run: createVocalHarmony
  },
  noiseRemoval: {
    label: 'AI Voice Noise Removal', category: 'Restoration',
    description: 'Real hosted voice/speech isolation via ElevenLabs Audio Isolation. Intended for vocal or spoken audio, not full-mix instrument separation.',
    status: 'ready', input: 'AudioBuffer (voice or vocal recording)', output: '{ buffer: AudioBuffer, method }', run: isolateVoiceRemote
  },
  stemSeparation: {
    label: 'AI Stem Separation (6 Stems)', category: 'Separation',
    description: 'Real hosted source separation via ElevenLabs six_stems_v1. Requires a configured server-side API key and internet connection.',
    status: 'ready', input: 'AudioBuffer (full mix)',
    output: '{ vocals, drums, bass, piano, guitar, other: AudioBuffer }', run: separateStemsRemote
  }
};

export async function runAiTool(key, audioBuffer, opts) {
  const tool = AI_REGISTRY[key];
  if (!tool) throw new Error(`Unknown AI Studio tool: ${key}`);
  return tool.run(audioBuffer, opts);
}
