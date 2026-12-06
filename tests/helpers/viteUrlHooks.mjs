// Test-only Node loader hook: emulates Vite's `?url` asset imports
// (e.g. `import url from './dsp-processor.js?url'`) so app modules that use
// them can be imported under `node --test`. Not used in the app or the build.
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('?url')) {
    const r = await nextResolve(specifier.slice(0, -4), context);
    return { url: r.url + '?url', shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.endsWith('?url')) {
    return { format: 'module', source: `export default ${JSON.stringify(url.slice(0, -4))};`, shortCircuit: true };
  }
  return nextLoad(url, context);
}
