// Phase 4 presentation guardrails for Mixer, Effects and Audio Processing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/css/mixer-effects-studio.css', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');

test('Phase 4 stylesheet loads after the existing redesign layers', () => {
  const phase1 = html.indexOf('./src/css/neon-redesign.css');
  const phase2 = html.indexOf('./src/css/desktop-workspace.css');
  const phase3 = html.indexOf('./src/css/recording-timeline-studio.css');
  const phase4 = html.indexOf('./src/css/mixer-effects-studio.css');
  assert.ok(phase1 >= 0 && phase2 > phase1 && phase3 > phase2 && phase4 > phase3);
});

test('Mixer redesign preserves all existing channel, bus, master and FX hooks', () => {
  assert.match(html, /class="view mixer-studio-view" id="view-mixer"/);
  for (const id of ['mixerConsole', 'mixerEmptyState', 'busConsole', 'masterStrip', 'addGroupBusBtn', 'addAuxBusBtn', 'fxRackTargetLabel', 'fxAddSelect', 'fxAddBtn', 'fxRackList', 'mixDownBtn', 'mixClearBtn']) {
    assert.ok(html.includes(`id="${id}"`), `mixer hook ${id} must remain`);
  }
  for (const hook of ['createChannelMeterUI', 'renderMixer', 'renderBuses', 'renderMasterStrip', 'renderFxRack', 'setReading']) assert.ok(app.includes(hook));
  assert.match(css, /\.mixer-console\.pro \.channel-strip/);
  assert.match(css, /\.mixer-master-panel/);
});

test('Effects redesign preserves all current processing controls and AI roadmap hooks', () => {
  assert.match(html, /class="view effects-studio-view" id="view-effects"/);
  for (const id of ['presetSelect', 'eqLow', 'eqMid', 'eqHigh', 'compSlider', 'limiterSlider', 'reverbSlider', 'delaySlider', 'modSelect', 'modAmountSlider', 'satSlider', 'widthSlider', 'pitchSlider', 'bpmDetectBtn']) {
    assert.ok(html.includes(`id="${id}"`), `effects hook ${id} must remain`);
  }
  for (const selector of ['.effects-preset-panel', '.effects-eq-panel', '.effects-dynamics-panel', '.effects-space-panel', '.effects-modulation-panel', '.effects-pitch-panel']) assert.ok(css.includes(selector));
});

test('FX rack retains dynamic plugin registry, parameter, bypass and unavailable-effect paths', () => {
  for (const hook of ['EFFECT_REGISTRY', 'hasEffectType', 'renderMissingFxCard', 'setBypass', 'setParam', 'setParams', 'populateFxAddSelect']) assert.ok(app.includes(hook));
  assert.match(css, /\.fx-card\.bypassed/);
  assert.match(css, /\.fx-card\.fx-missing/);
  assert.match(css, /\.fx-param-row/);
});

test('Mixer and effects layouts adapt to compact screens and reduced motion', () => {
  assert.match(css, /max-width:\s*900px/);
  assert.match(css, /max-width:\s*560px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /var\(--touch-target\)/);
});

test('Phase 5 baseline metadata remains aligned', () => {
  assert.match(sw, /reeltape-v2\.33\.0/);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const info = JSON.parse(fs.readFileSync(new URL('../data/app-info.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '2.8.0');
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(info.version, pkg.version);
});

test('mixer send controls expose persisted pre/post-fader routing without redesign changes', () => {
  assert.match(app, /ch-send-mode/);
  assert.match(app, /track\.sendModes\[bus\.id\] = mode\.value/);
  assert.match(app, /option value="pre">Pre/);
  assert.match(app, /option value="post">Post/);
});
