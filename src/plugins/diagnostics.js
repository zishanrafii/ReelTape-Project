// Plugin ecosystem diagnostics: host compatibility and repeatable workload benchmarks.
// These helpers report measurements; they do not claim to isolate or certify plugins.
import { PLUGIN_API_VERSION, PLUGIN_TYPES, validateManifest, normalizeManifest } from './manifest.js';

function monotonicNow() {
  return globalThis.performance?.now ? globalThis.performance.now() : Date.now();
}

function percentile(sorted, fraction) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

/** Return a structured compatibility report without activating plugin code. */
export function inspectPluginCompatibility(input, capabilities = {}) {
  const report = {
    compatible: false,
    pluginId: input?.id || null,
    pluginType: input?.type || null,
    hostApiVersion: PLUGIN_API_VERSION,
    checks: [],
    errors: []
  };
  try {
    const manifest = normalizeManifest(input && typeof input === 'object' ? { ...input, permissions: [...(input.permissions || [])] } : input);
    validateManifest(manifest);
    report.checks.push({ id: 'manifest', passed: true, detail: 'Manifest contract is valid.' });
    report.checks.push({ id: 'plugin-type', passed: PLUGIN_TYPES.includes(manifest.type), detail: `Plugin type: ${manifest.type}` });
    if (manifest.worklet) {
      const passed = capabilities.audioWorklet !== false;
      report.checks.push({ id: 'audio-worklet', passed, detail: passed ? 'AudioWorklet is available or capability was not specified.' : 'Host does not support AudioWorklet.' });
      if (!passed) report.errors.push('This plugin requires AudioWorklet support.');
    }
    if (manifest.sandboxedPatch) {
      const passed = capabilities.worker !== false;
      report.checks.push({ id: 'worker', passed, detail: passed ? 'Worker support is available or capability was not specified.' : 'Host does not support Workers.' });
      if (!passed) report.errors.push('This plugin requires Worker support.');
    }
    report.pluginId = manifest.id;
    report.pluginType = manifest.type;
  } catch (error) {
    report.checks.push({ id: 'manifest', passed: false, detail: error.message });
    report.errors.push(error.message);
  }
  report.compatible = report.errors.length === 0 && report.checks.every((check) => check.passed);
  return report;
}

/**
 * Benchmark a plugin workload with bounded iterations. The caller supplies
 * representative inputs; run this in a Worker for CPU-heavy/untrusted work.
 */
export async function benchmarkPluginTask(task, options = {}) {
  if (typeof task !== 'function') throw new TypeError('benchmarkPluginTask expects a function');
  const iterations = Math.max(1, Math.min(10000, Math.floor(Number(options.iterations) || 100)));
  const warmup = Math.max(0, Math.min(1000, Math.floor(Number(options.warmup) || 0)));
  const makeInput = typeof options.inputFactory === 'function' ? options.inputFactory : () => undefined;
  const now = typeof options.now === 'function' ? options.now : monotonicNow;
  for (let index = 0; index < warmup; index += 1) await task(makeInput(index), { iteration: index, warmup: true });

  const durations = [];
  let failure = null;
  for (let index = 0; index < iterations; index += 1) {
    const started = now();
    try {
      await task(makeInput(index), { iteration: index, warmup: false });
      durations.push(Math.max(0, now() - started));
    } catch (error) {
      failure = { iteration: index, message: String(error?.message || error) };
      break;
    }
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const totalMs = durations.reduce((sum, value) => sum + value, 0);
  const completed = durations.length;
  return {
    ok: failure === null,
    requestedIterations: iterations,
    warmupIterations: warmup,
    completedIterations: completed,
    failure,
    durationMs: {
      total: totalMs,
      average: completed ? totalMs / completed : 0,
      median: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      max: sorted.at(-1) || 0
    },
    throughputPerSecond: totalMs > 0 ? completed * 1000 / totalMs : null
  };
}
