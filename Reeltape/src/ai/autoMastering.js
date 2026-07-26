// Auto Mastering: a rule-based mastering chain (highpass rumble filter ->
// gentle presence EQ -> bus compressor -> brickwall-ish limiter), rendered
// offline through Web Audio's real DSP nodes. This is NOT a trained
// "AI mastering" model (there is no reference-matching neural network
// here) — it is a fixed, sensible signal chain, same idea as an "Auto"
// button on a hardware channel strip. That distinction is reported in
// the result rather than being disguised as machine learning.
import { createParametricEQ } from '../effects/eq.js';
import { createCompressor, createLimiter } from '../effects/dynamics.js';

function peakAndRms(audioBuffer) {
  let peak = 0, sumSq = 0, n = 0;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      peak = Math.max(peak, Math.abs(data[i]));
      sumSq += data[i] * data[i];
      n++;
    }
  }
  return { peak, rms: Math.sqrt(sumSq / Math.max(1, n)) };
}

function toDb(x) { return x > 0 ? 20 * Math.log10(x) : -Infinity; }

export async function autoMaster(audioBuffer, opts = {}) {
  const targetCeilingDb = opts.targetCeilingDb ?? -1;
  const before = peakAndRms(audioBuffer);

  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OfflineCtx(audioBuffer.numberOfChannels, audioBuffer.length, audioBuffer.sampleRate);

  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;

  const eq = createParametricEQ(ctx);
  eq.setParam('hpFreq', 40);          // clear sub-rumble
  eq.setParam('band1Gain', 0.5);      // slight low warmth
  eq.setParam('band3Gain', 1);        // gentle presence lift
  eq.setParam('band4Gain', 0.5);      // slight air

  const comp = createCompressor(ctx);
  comp.applyPreset('gentle');

  const limiter = createLimiter(ctx);
  limiter.setParam('ceilingDb', targetCeilingDb);

  source.connect(eq.input);
  eq.output.connect(comp.input);
  comp.output.connect(limiter.input);
  limiter.output.connect(ctx.destination);

  source.start(0);
  const rendered = await ctx.startRendering();
  const after = peakAndRms(rendered);

  return {
    buffer: rendered,
    method: 'Rule-based mastering chain: highpass + gentle EQ + bus compressor + limiter (not a trained AI model)',
    before: { peakDb: toDb(before.peak), rmsDb: toDb(before.rms) },
    after: { peakDb: toDb(after.peak), rmsDb: toDb(after.rms) }
  };
}
