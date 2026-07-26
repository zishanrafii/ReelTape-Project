// DOM builder for the per-strip metering widget used by tracks, buses and
// the master channel in the professional mixer (Phase 2). Kept separate
// from app.js so the meter markup/update logic has one place to live.

const DB_MIN = -60;
const DB_MAX = 0;

function dbToPercent(db) {
  if (db === -Infinity || Number.isNaN(db)) return 0;
  const clamped = Math.max(DB_MIN, Math.min(DB_MAX, db));
  return ((clamped - DB_MIN) / (DB_MAX - DB_MIN)) * 100;
}

// Builds a small stereo meter: two vertical bars (L/R), a clip LED,
// a phase-correlation dot, and a LUFS(approx.) readout.
export function createChannelMeterUI() {
  const root = document.createElement('div');
  root.className = 'ch-meter';

  const bars = document.createElement('div');
  bars.className = 'ch-meter-bars';
  const barL = document.createElement('div');
  barL.className = 'ch-meter-bar';
  const barLFill = document.createElement('div');
  barLFill.className = 'ch-meter-fill';
  barL.appendChild(barLFill);
  const barR = document.createElement('div');
  barR.className = 'ch-meter-bar';
  const barRFill = document.createElement('div');
  barRFill.className = 'ch-meter-fill';
  barR.appendChild(barRFill);
  bars.append(barL, barR);

  const clipLed = document.createElement('button');
  clipLed.type = 'button';
  clipLed.className = 'ch-meter-clip';
  clipLed.title = 'Clipping — click to reset';

  const corr = document.createElement('div');
  corr.className = 'ch-meter-corr';
  corr.title = 'Stereo phase correlation';
  const corrDot = document.createElement('div');
  corrDot.className = 'ch-meter-corr-dot';
  corr.appendChild(corrDot);

  const lufs = document.createElement('div');
  lufs.className = 'ch-meter-lufs';
  lufs.textContent = 'LUFS ~ —';

  root.append(bars, clipLed, corr, lufs);

  function setReading(reading, onResetClip) {
    if (!reading) {
      barLFill.style.height = '0%';
      barRFill.style.height = '0%';
      corrDot.style.left = '50%';
      lufs.textContent = 'LUFS ~ —';
      return;
    }
    barLFill.style.height = `${dbToPercent(reading.peakDbL)}%`;
    barRFill.style.height = `${dbToPercent(reading.peakDbR)}%`;
    barLFill.classList.toggle('hot', reading.peakDbL > -3);
    barRFill.classList.toggle('hot', reading.peakDbR > -3);
    clipLed.classList.toggle('on', reading.clipping);
    // correlation -1..1 mapped to 0%..100% across the little track
    corrDot.style.left = `${((reading.correlation + 1) / 2) * 100}%`;
    lufs.textContent = reading.lufsApprox === -Infinity
      ? 'LUFS ~ —'
      : `LUFS ~ ${reading.lufsApprox.toFixed(1)}`;
  }

  clipLed.addEventListener('click', () => {
    clipLed.classList.remove('on');
    if (typeof onResetClip === 'function') onResetClip();
  });

  return { root, setReading };
}
