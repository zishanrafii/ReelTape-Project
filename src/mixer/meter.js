// Lightweight real-time metering built on AnalyserNode. Used for every
// channel strip (tracks, buses, master): stereo peak, RMS, a *approximate*
// integrated loudness figure, stereo phase correlation, and a latching
// clip indicator.
//
// Honesty note: `lufsApprox` is a rolling RMS-based estimate, not a
// broadcast-certified ITU-R BS.1770 LUFS meter (no K-weighting / gating
// filters). It's clearly labeled "LUFS (approx.)" in the UI for that reason.

export class ChannelMeter {
  constructor(ctx, { fftSize = 1024, historySeconds = 3 } = {}) {
    this.ctx = ctx;
    this.splitter = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserR = ctx.createAnalyser();
    this.analyserL.fftSize = fftSize;
    this.analyserR.fftSize = fftSize;
    this.splitter.connect(this.analyserL, 0);
    this.splitter.connect(this.analyserR, 1);
    this._bufL = new Float32Array(fftSize);
    this._bufR = new Float32Array(fftSize);
    this._clipLatched = false;
    this._lufsHistory = [];
    this._lufsHistoryMax = Math.ceil((historySeconds * ctx.sampleRate) / fftSize);
  }

  // Connect whatever you want metered into this node (in addition to its
  // normal downstream connection — an AnalyserNode is a passive tap and
  // doesn't need to be in the main signal path).
  input() { return this.splitter; }

  resetClip() { this._clipLatched = false; }

  read() {
    this.analyserL.getFloatTimeDomainData(this._bufL);
    this.analyserR.getFloatTimeDomainData(this._bufR);
    const n = this._bufL.length;
    let peakL = 0, peakR = 0, sumSqL = 0, sumSqR = 0, cov = 0, clippedSamples = 0;

    for (let i = 0; i < n; i++) {
      const l = this._bufL[i], r = this._bufR[i];
      if (Math.abs(l) > peakL) peakL = Math.abs(l);
      if (Math.abs(r) > peakR) peakR = Math.abs(r);
      if (Math.abs(l) >= 0.999) clippedSamples++;
      if (Math.abs(r) >= 0.999) clippedSamples++;
      sumSqL += l * l;
      sumSqR += r * r;
      cov += l * r;
    }

    const rmsL = Math.sqrt(sumSqL / n);
    const rmsR = Math.sqrt(sumSqR / n);
    if (peakL >= 0.999 || peakR >= 0.999) this._clipLatched = true;

    const denom = Math.sqrt(sumSqL * sumSqR);
    const correlation = denom > 0 ? cov / denom : 1;

    const avgRms = (rmsL + rmsR) / 2;
    this._lufsHistory.push(avgRms);
    if (this._lufsHistory.length > this._lufsHistoryMax) this._lufsHistory.shift();
    const meanSq = this._lufsHistory.reduce((s, v) => s + v * v, 0) / this._lufsHistory.length;
    const lufsApprox = meanSq > 0 ? -0.691 + 10 * Math.log10(meanSq) : -Infinity;

    return {
      peakL, peakR,
      peakDbL: toDb(peakL), peakDbR: toDb(peakR),
      rmsDbL: toDb(rmsL), rmsDbR: toDb(rmsR),
      correlation,          // -1 (out of phase) .. 0 (uncorrelated) .. 1 (mono/in-phase)
      lufsApprox,           // rolling ~3s loudness estimate, in "LU-ish" dB
      clipping: this._clipLatched,
      clippedSamples
    };
  }
}

function toDb(v) {
  return v > 0 ? 20 * Math.log10(v) : -Infinity;
}
