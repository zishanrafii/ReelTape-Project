import { defineConfig } from 'vite';

// Reeltape build config.
// - Plain ES modules, no framework: Vite is used purely as a dev server + bundler.
// - `public/` (manifest, service worker, icons) is copied to the build output as-is.
// - `base` defaults to '/', which is correct for `npm run dev`, a custom
//   domain, or a GitHub Pages *user/org* site (username.github.io). A
//   GitHub Pages *project* site (username.github.io/repo-name) needs
//   base: '/repo-name/' instead — the bundled .github/workflows/deploy.yml
//   sets VITE_BASE_PATH to that automatically at build time, so nothing
//   needs to be edited by hand for that case.
export default defineConfig({
  root: '.',
  publicDir: 'public',
  base: process.env.VITE_BASE_PATH || '/',
  build: {
    outDir: 'dist',
    target: 'es2020',
    sourcemap: true
  },
  server: {
    port: 5173,
    open: true,
    proxy: { '/api': 'http://127.0.0.1:8787' }
  }
});
