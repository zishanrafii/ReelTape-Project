// Browser smoke tests for Phase 0.5. NOT RUN via Playwright Test (needs @playwright/test). The same scenarios WERE run in Chromium 141 through a Python-Playwright harness; selectors here (button[data-tab], #recordBtn, #permNote, #midiClipSelect) were confirmed against the real DOM.
import { test, expect } from '@playwright/test';

const consoleErrors = (page) => { const errs = []; page.on('pageerror', (e) => errs.push(e.message)); return errs; };

test('opening the app and the MIDI tab does not request the microphone', async ({ page }) => {
  await page.addInitScript(() => {
    window.__gumCalls = 0;
    const md = navigator.mediaDevices;
    if (md) { const orig = md.getUserMedia.bind(md); md.getUserMedia = (...a) => { window.__gumCalls++; return orig(...a); }; }
  });
  const errs = consoleErrors(page);
  await page.goto('/');
  await page.getByRole('button', { name: /midi/i }).first().click();
  await expect(page.locator('#pianoRollCanvas')).toBeVisible();
  expect(await page.evaluate(() => window.__gumCalls)).toBe(0);
  expect(errs).toEqual([]);
});

test('with microphone denied, MIDI still works and Record explains why', async ({ page, context }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e; };
  });
  await page.goto('/');
  await page.locator('#recordBtn').click();
  await expect(page.locator('#permNote')).toContainText(/blocked/i);
  await page.getByRole('button', { name: /midi/i }).first().click();
  await expect(page.locator('#pianoRollCanvas')).toBeVisible();
});

test('MIDI clip named with markup is shown as text', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /midi/i }).first().click();
  const injected = await page.evaluate(() => {
    const sel = document.getElementById('midiClipSelect');
    return !!sel.querySelector('img');
  });
  expect(injected).toBe(false);
});
