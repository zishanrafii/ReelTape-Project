// ESLint flat config (ESLint 9+). NOT YET RUN: dev dependencies could not be
// installed in the environment where this was authored.
// To enable:  npm i -D eslint globals   then   npx eslint src tests
// Deliberately dependency-free (no `import`), so it loads as soon as eslint is installed.
const browserGlobals = {
  window: 'readonly', document: 'readonly', navigator: 'readonly', localStorage: 'readonly',
  indexedDB: 'readonly', requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly',
  AudioContext: 'readonly', OfflineAudioContext: 'readonly', AudioWorkletNode: 'readonly',
  MediaRecorder: 'readonly', Blob: 'readonly', URL: 'readonly', Worker: 'readonly',
  TextEncoder: 'readonly', TextDecoder: 'readonly', console: 'readonly', setTimeout: 'readonly',
  clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', devicePixelRatio: 'readonly',
  prompt: 'readonly', confirm: 'readonly', alert: 'readonly', fetch: 'readonly', Event: 'readonly'
};
export default [
  { ignores: ['dist/**', 'node_modules/**', 'src/vendor/**'] },
  {
    files: ['src/**/*.js', 'public/**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: browserGlobals },
    rules: {
      'no-undef': 'error', 'no-unused-vars': ['warn', { args: 'none' }], 'no-dupe-keys': 'error',
      'no-unreachable': 'error', 'no-eval': 'error', 'no-new-func': 'error', 'no-implied-eval': 'error'
    }
  },
  {
    files: ['tests/**/*.js', 'tests/**/*.mjs', 'e2e/**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...browserGlobals, process: 'readonly', globalThis: 'readonly', structuredClone: 'readonly' } }
  }
];
