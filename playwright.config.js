// Playwright config. NOT YET RUN: dev dependencies could not be installed
// where this was authored. To enable:
//   npm i -D @playwright/test && npx playwright install chromium && npx playwright test
export default {
  testDir: './e2e',
  webServer: { command: 'npm run build && npm run preview -- --port 4173', url: 'http://localhost:4173', reuseExistingServer: true, timeout: 120000 },
  use: {
    baseURL: 'http://localhost:4173',
    launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }
  }
};
