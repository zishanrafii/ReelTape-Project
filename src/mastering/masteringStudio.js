import { fftInPlace, nextPowerOfTwo } from '../ai/fft.js';

export const MASTERING_PRESETS = Object.freeze({
  balanced: { label: 'Balanced', lowThreshold: -24, midThreshold: -25, highThreshold: -26, ratio: 1.8, width: 1, ceiling: -1 },
  streaming: { label: 'Streaming Safe', lowThreshold: -26, midThreshold: -27, highThreshold: -28, ratio: 2, width: 1, ceiling: -1.2 },
  punch: { label: 'Punch & Clarity', lowThreshold: -21, midThreshold: -24, highThreshold: -25, ratio: 2.4, width: 1.08, ceiling: -1 },
  warm: { label: 'Warm', lowThreshold: -22, midThreshold: -25, highThreshold: -28, ratio: 1.7, width: 0.96, ceiling: -1.5 },
  wide: { label: 'Wide', lowThreshold: -25, midThreshold: -26, highThreshold: -27, ratio: 1.8, width: 1.18, ceiling: -1 }
});

const db = (v) => v > 0 ? 20 * Math.log10(v) : -Infinity;
const linear = (v) => 10 ** (v / 20);

function biquadCoefficients(type, sampleRate) {
  // K-weighting approximation: 60 Hz high-pass followed by a +4 dB high shelf.
  const w = 2 * Math.PI * (type === 'highpass' ? 60 : 1500) / sampleRate;
  const c = Math.cos(w), s = Math.sin(w), alpha = s / (2 * (type === 'highpass' ? 0.707 : 0.707));
  if (type === 'highpass') {
    const a0 = 1 + alpha;
    return { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: -2 * c / a0, a2: (1 - alpha) / a0 };
  }
  const A = 10 ** (4 / 40), shelfW = 2 * Math.PI * 1500 / sampleRate, cs = Math.cos(shelfW), ss = Math.sin(shelfW);
  const al = ss / 2 * Math.sqrt(2), beta = 2 * Math.sqrt(A) * al;
  const a0 = (A + 1) - (A - 1) * cs + beta;
  return { b0: A * ((A + 1) + (A - 1) * cs + beta) / a0, b1: -2 * A * ((A - 1) + (A + 1) * cs) / a0, b2: A * ((A + 1) + (A - 1) * cs - beta) / a0, a1: 2 * ((A - 1) - (A + 1) * cs) / a0, a2: ((A + 1) - (A - 1) * cs - beta) / a0 };
}

function filterChannel(input, coeff) {
  const out = new Float64Array(input.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i]; const y = coeff.b0*x + coeff.b1*x1 + coeff.b2*x2 - coeff.a1*y1 - coeff.a2*y2;
    out[i] = y; x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
  return out;
}

export function analyzeLoudness(audioBuffer) {
  if (!audioBuffer?.length || audioBuffer.numberOfChannels < 1) throw new Error('A non-empty audio buffer is required.');
  const sr = audioBuffer.sampleRate;
  const hp = biquadCoefficients('highpass', sr), shelf = biquadCoefficients('shelf', sr);
  const channels = Array.from({ length: Math.min(2, audioBuffer.numberOfChannels) }, (_, ch) => filterChannel(filterChannel(audioBuffer.getChannelData(ch), hp), shelf));
  const block = Math.max(1, Math.round(sr * 0.4));
  const energies = [];
  for (let start = 0; start < audioBuffer.length; start += block) {
    const end = Math.min(audioBuffer.length, start + block); let sum = 0;
    for (const channel of channels) { let e = 0; for (let i = start; i < end; i++) e += channel[i] * channel[i]; sum += e / Math.max(1, end - start); }
    energies.push(sum);
  }
  const lufsOf = (values) => values.length ? -0.691 + 10 * Math.log10(values.reduce((a,b)=>a+b,0) / values.length) : -Infinity;
  const absolute = energies.filter((e) => -0.691 + 10 * Math.log10(Math.max(e, 1e-20)) >= -70);
  const ungated = lufsOf(absolute);
  const relativeGate = ungated - 10;
  const gated = absolute.filter((e) => -0.691 + 10 * Math.log10(Math.max(e, 1e-20)) >= relativeGate);
  const integratedLufs = lufsOf(gated);
  let samplePeak = 0, truePeak = 0, sumSq = 0, count = 0;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const v = data[i]; samplePeak = Math.max(samplePeak, Math.abs(v)); sumSq += v*v; count++;
      const p0 = i > 0 ? data[i - 1] : v, p1 = v;
      const p2 = i + 1 < data.length ? data[i + 1] : v, p3 = i + 2 < data.length ? data[i + 2] : p2;
      for (let phase = 1; phase < 4; phase++) {
        const t = phase / 4;
        const interp = 0.5 * ((2*p1) + (-p0+p2)*t + (2*p0-5*p1+4*p2-p3)*t*t + (-p0+3*p1-3*p2+p3)*t*t*t);
        truePeak = Math.max(truePeak, Math.abs(interp));
      }
    }
  }
  truePeak = Math.max(truePeak, samplePeak);
  return { integratedLufs, samplePeakDb: db(samplePeak), truePeakDb: db(truePeak), rmsDb: db(Math.sqrt(sumSq / Math.max(1,count))), method: 'BS.1770-style K-weighted 400 ms blocks with absolute/relative gating; 4x cubic-interpolated true-peak estimate' };
}

export function analyzeSpectrum(audioBuffer, size = 2048) {
  const n = nextPowerOfTwo(size), channel = audioBuffer.getChannelData(0), start = Math.max(0, Math.floor((channel.length - n) / 2));
  const real = new Float64Array(n), imag = new Float64Array(n);
  for (let i = 0; i < n; i++) { const sample = channel[(start + i) % channel.length] || 0; real[i] = sample * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))); }
  fftInPlace(real, imag);
  return Array.from({ length: n / 2 }, (_, i) => ({ frequency: i * audioBuffer.sampleRate / n, magnitudeDb: db(Math.hypot(real[i], imag[i]) / n) }));
}

export async function renderMasteredBuffer(source, presetName = 'balanced', options = {}) {
  if (!source?.length) throw new Error('No mixdown audio to master.');
  const preset = MASTERING_PRESETS[presetName] || MASTERING_PRESETS.balanced;
  const width = Math.max(0, Math.min(1.5, Number(options.width ?? preset.width)));
  const ceiling = Math.max(-6, Math.min(-0.1, Number(options.ceiling ?? preset.ceiling)));
  const ctx = new OfflineAudioContext(2, source.length, source.sampleRate);
  const src = ctx.createBufferSource(); src.buffer = source;
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const ll = ctx.createGain(), lr = ctx.createGain(), rl = ctx.createGain(), rr = ctx.createGain();
  ll.gain.value = (1 + width) / 2; lr.gain.value = (1 - width) / 2; rl.gain.value = (1 - width) / 2; rr.gain.value = (1 + width) / 2;
  if (source.numberOfChannels === 1) {
    const monoToStereo = ctx.createChannelMerger(2);
    src.connect(monoToStereo, 0, 0); src.connect(monoToStereo, 0, 1); monoToStereo.connect(split);
  } else src.connect(split);
  split.connect(ll, 0); split.connect(lr, 0); split.connect(rl, 1); split.connect(rr, 1);
  ll.connect(merge, 0, 0); rr.connect(merge, 0, 1); rl.connect(merge, 0, 0); lr.connect(merge, 0, 1);

  const low = ctx.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 250;
  const lowRemove = ctx.createBiquadFilter(); lowRemove.type = 'highpass'; lowRemove.frequency.value = 250;
  const mid = ctx.createBiquadFilter(); mid.type = 'lowpass'; mid.frequency.value = 4000;
  const high = ctx.createBiquadFilter(); high.type = 'highpass'; high.frequency.value = 4000;
  const sum = ctx.createGain();
  const bands = [
    { filter: low, comp: ctx.createDynamicsCompressor(), threshold: preset.lowThreshold },
    { filter: mid, comp: ctx.createDynamicsCompressor(), threshold: preset.midThreshold },
    { filter: high, comp: ctx.createDynamicsCompressor(), threshold: preset.highThreshold }
  ];
  merge.connect(low); merge.connect(lowRemove); lowRemove.connect(mid); lowRemove.connect(high);
  bands.forEach(({ filter, comp, threshold }) => { comp.threshold.value = threshold; comp.knee.value = 12; comp.ratio.value = preset.ratio; comp.attack.value = 0.012; comp.release.value = 0.16; filter.connect(comp).connect(sum); });
  const limiter = ctx.createDynamicsCompressor(); limiter.threshold.value = ceiling; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.08;
  const ceilingGain = ctx.createGain(); ceilingGain.gain.value = linear(ceiling + 0.3);
  sum.connect(limiter).connect(ceilingGain).connect(ctx.destination);
  src.start(0);
  return ctx.startRendering();
}
