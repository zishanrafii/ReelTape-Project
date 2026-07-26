// One-time-per-AudioContext loader for the AudioWorklet-based effects
// (Noise Gate, Bitcrusher). Both the live playback AudioContext and any
// OfflineAudioContext used for export need the module registered
// separately (Web Audio scopes worklet modules per-context).
import workletUrl from './dsp-processor.js?url';

const loadedContexts = new WeakSet();

export async function ensureWorkletsLoaded(ctx) {
  if (loadedContexts.has(ctx)) return;
  await ctx.audioWorklet.addModule(workletUrl);
  loadedContexts.add(ctx);
}
