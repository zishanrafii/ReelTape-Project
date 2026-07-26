// A plain radix-2 Cooley-Tukey FFT. Used only by the analysis helpers in
// this folder (chroma / key / chord detection) to turn short windows of
// audio into a frequency spectrum. This is standard, real signal
// processing math — not a machine-learning model, and not a placeholder.
//
// Input length must be a power of two; callers zero-pad as needed.

export function nextPowerOfTwo(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

// In-place FFT over parallel real/imag arrays of length N (power of two).
export function fftInPlace(real, imag) {
  const n = real.length;
  if (n !== imag.length) throw new Error('fftInPlace: real/imag length mismatch');
  if (n <= 1) return;
  if ((n & (n - 1)) !== 0) throw new Error('fftInPlace: length must be a power of two');

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1, curIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const uRe = real[i + k];
        const uIm = imag[i + k];
        const vRe = real[i + k + len / 2] * curRe - imag[i + k + len / 2] * curIm;
        const vIm = real[i + k + len / 2] * curIm + imag[i + k + len / 2] * curRe;
        real[i + k] = uRe + vRe;
        imag[i + k] = uIm + vIm;
        real[i + k + len / 2] = uRe - vRe;
        imag[i + k + len / 2] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        const nextIm = curRe * wIm + curIm * wRe;
        curRe = nextRe; curIm = nextIm;
      }
    }
  }
}

// Convenience: magnitude spectrum of one real-valued frame (Hann-windowed
// by the caller if desired). Returns a Float32Array of length N/2.
export function magnitudeSpectrum(frame) {
  const n = nextPowerOfTwo(frame.length);
  const real = new Float64Array(n);
  const imag = new Float64Array(n);
  real.set(frame);
  fftInPlace(real, imag);
  const half = n / 2;
  const mags = new Float32Array(half);
  for (let i = 0; i < half; i++) mags[i] = Math.hypot(real[i], imag[i]);
  return mags;
}
