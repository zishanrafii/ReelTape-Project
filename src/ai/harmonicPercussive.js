// Classical harmonic/percussive source separation (HPSS) using median-filtered
// STFT masks. This is transparent DSP, not six-way neural stem separation.
import { fftInPlace } from './fft.js';

function cloneEmpty(buffer) {
  if (typeof globalThis.AudioBuffer === 'function') return new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate });
  const channels = Array.from({ length: buffer.numberOfChannels }, () => new Float32Array(buffer.length));
  return { numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate, duration: buffer.length / buffer.sampleRate, getChannelData(ch) { return channels[ch]; }, copyToChannel(data, ch) { channels[ch].set(data); } };
}
const median = (arr) => { const sorted = arr.slice().sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)] || 0; };

export function separateHarmonicPercussive(buffer, { frameSize = 2048, timeRadius = 4, frequencyRadius = 8, maskPower = 2 } = {}) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || !Number.isInteger(buffer.length) || !buffer.sampleRate) throw new TypeError('A valid AudioBuffer is required.');
  const size = Math.max(512, Math.min(8192, 2 ** Math.round(Math.log2(frameSize))));
  const hop = size >> 2, bins = size >> 1;
  const harmonic = cloneEmpty(buffer), percussive = cloneEmpty(buffer);
  const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)));
  const frameCount = Math.ceil(buffer.length / hop) + 1;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const input = buffer.getChannelData(ch);
    const re = [], im = [], mag = Array.from({ length: bins }, () => new Float64Array(frameCount));
    for (let f = 0; f < frameCount; f++) {
      const real = new Float64Array(size), imag = new Float64Array(size), start = f * hop - (size >> 1);
      for (let i = 0; i < size; i++) { const ix = start + i; if (ix >= 0 && ix < input.length) real[i] = input[ix] * window[i]; }
      fftInPlace(real, imag); re.push(real); im.push(imag);
      for (let b = 0; b < bins; b++) mag[b][f] = Math.hypot(real[b], imag[b]);
    }
    const outH = new Float64Array(buffer.length), outP = new Float64Array(buffer.length), norm = new Float64Array(buffer.length);
    for (let f = 0; f < frameCount; f++) {
      const hr = new Float64Array(size), hi = new Float64Array(size), pr = new Float64Array(size), pi = new Float64Array(size);
      for (let b = 0; b < bins; b++) {
        const tv = [], fv = [];
        for (let d = -timeRadius; d <= timeRadius; d++) if (f + d >= 0 && f + d < frameCount) tv.push(mag[b][f + d]);
        for (let d = -frequencyRadius; d <= frequencyRadius; d++) if (b + d >= 0 && b + d < bins) fv.push(mag[b + d][f]);
        const hm = median(tv), pm = median(fv);
        const h = hm ** maskPower, p = pm ** maskPower, mask = h + p > 1e-18 ? h / (h + p) : 0.5;
        hr[b] = re[f][b] * mask; hi[b] = im[f][b] * mask;
        pr[b] = re[f][b] * (1 - mask); pi[b] = im[f][b] * (1 - mask);
      }
      for (let b = 1; b < bins; b++) { hr[size - b] = hr[b]; hi[size - b] = -hi[b]; pr[size - b] = pr[b]; pi[size - b] = -pi[b]; }
      // Inverse FFT via conjugation around the forward transform.
      for (let i = 0; i < size; i++) { hi[i] = -hi[i]; pi[i] = -pi[i]; }
      fftInPlace(hr, hi); fftInPlace(pr, pi);
      const start = f * hop - (size >> 1);
      for (let i = 0; i < size; i++) { const ix = start + i; if (ix < 0 || ix >= buffer.length) continue; const w = window[i]; outH[ix] += hr[i] / size * w; outP[ix] += pr[i] / size * w; norm[ix] += w * w; }
    }
    const hData = harmonic.getChannelData(ch), pData = percussive.getChannelData(ch);
    for (let i = 0; i < buffer.length; i++) { const n = norm[i] > 1e-9 ? norm[i] : 1; hData[i] = outH[i] / n; pData[i] = outP[i] / n; }
  }
  return { harmonic, percussive, method: 'STFT median-filter harmonic/percussive separation (HPSS, local DSP). Produces two approximate components only; not vocals/drums/bass/piano/guitar stem separation.' };
}
