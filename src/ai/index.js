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
  ...AI_PLACEHOLDERS
};

export async function runAiTool(key, audioBuffer, opts) {
  const tool = AI_REGISTRY[key];
  if (!tool) throw new Error(`Unknown AI Studio tool: ${key}`);
  return tool.run(audioBuffer, opts);
}
