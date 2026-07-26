// Thin wrapper so BPM detection appears in the AI Studio registry with
// the same async (audioBuffer) => result contract as every other tool
// here. The actual estimator already existed pre-Phase-5 in utils/dsp.js
// (autocorrelation of an energy envelope) — this just adapts it, it does
// not reimplement or duplicate it.
import { estimateBpm } from '../utils/dsp.js';

export async function detectBpm(audioBuffer) {
  const bpm = estimateBpm(audioBuffer);
  return {
    bpm,
    method: 'Energy-envelope autocorrelation (algorithmic, not ML) — treat as a suggested tempo'
  };
}
