// Logic behind the design-system primitives (pure functions; DOM behaviour is covered by the browser smoke run).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInitialTheme, nextTheme } from '../src/ui/theme.js';
import { computeTooltipPosition, formatShortcut } from '../src/ui/ds/tooltip.js';
import { toastDuration, normalizeType, TOAST_TYPES, MAX_VISIBLE } from '../src/ui/ds/toast.js';
import { nextTabIndex } from '../src/ui/ds/tabs.js';
import { shouldIgnoreShortcut } from '../src/ui/shortcuts.js';
import { clipNoteColor } from '../src/midi/pianoRoll.js';

test('theme: saved choice wins, otherwise OS preference; unknown saved value is ignored', () => {
  assert.equal(resolveInitialTheme('light', false), 'light');
  assert.equal(resolveInitialTheme('dark', true), 'dark');
  assert.equal(resolveInitialTheme(null, true), 'light');
  assert.equal(resolveInitialTheme(null, false), 'dark');
  assert.equal(resolveInitialTheme('nonsense', true), 'light');
  assert.equal(resolveInitialTheme('midnight', false, ['dark', 'light', 'midnight']), 'midnight', 'plugin themes are honoured when registered');
});

test('theme: cycling wraps and recovers from an unknown current theme', () => {
  assert.equal(nextTheme('dark', ['dark', 'light']), 'light');
  assert.equal(nextTheme('light', ['dark', 'light']), 'dark');
  assert.equal(nextTheme('light', ['dark', 'light', 'plug']), 'plug');
  assert.equal(nextTheme('plug', ['dark', 'light', 'plug']), 'dark');
  assert.equal(nextTheme('removed', ['dark', 'light']), 'dark');
});

test('tooltip placement: above by default, flips below at the top edge, clamps to the viewport', () => {
  const vp = { width: 400, height: 600 };
  const tip = { width: 100, height: 24 };
  assert.deepEqual(computeTooltipPosition({ left: 150, top: 300, width: 40, height: 32 }, tip, vp), { left: 120, top: 268, placement: 'top' });
  assert.equal(computeTooltipPosition({ left: 150, top: 10, width: 40, height: 32 }, tip, vp).placement, 'bottom');
  assert.equal(computeTooltipPosition({ left: 0, top: 300, width: 10, height: 10 }, tip, vp).left, 8, 'clamped to left margin');
  assert.equal(computeTooltipPosition({ left: 390, top: 300, width: 10, height: 10 }, tip, vp).left, 292, 'clamped to right margin');
  const bottomEdge = computeTooltipPosition({ left: 100, top: 5, width: 10, height: 590 }, tip, vp);
  assert.ok(bottomEdge.top + tip.height <= vp.height - 8, 'never overflows the bottom');
});

test('shortcut formatting is platform aware', () => {
  assert.deepEqual(formatShortcut('Mod+Shift+Z', false), ['Ctrl', 'Shift', 'Z']);
  assert.deepEqual(formatShortcut('Mod+Shift+Z', true), ['⌘', '⇧', 'Z']);
  assert.deepEqual(formatShortcut('Space'), ['Space']);
  assert.deepEqual(formatShortcut(''), []);
});

test('toast: types normalised, errors persist longer, long messages get more time', () => {
  assert.deepEqual(TOAST_TYPES, ['info', 'success', 'warning', 'error']);
  assert.equal(normalizeType('error'), 'error'); assert.equal(normalizeType('bogus'), 'info'); assert.equal(normalizeType(undefined), 'info');
  assert.ok(toastDuration('error', 'x') > toastDuration('warning', 'x'));
  assert.ok(toastDuration('warning', 'x') > toastDuration('info', 'x'));
  assert.ok(toastDuration('info', 'x'.repeat(200)) > toastDuration('info', 'short'));
  assert.ok(toastDuration('info', 'x'.repeat(5000)) <= 2600 + 4000, 'bounded');
  assert.ok(MAX_VISIBLE >= 2 && MAX_VISIBLE <= 4);
});

test('tabs: arrow/Home/End keyboard model wraps and ignores other keys', () => {
  assert.equal(nextTabIndex('ArrowRight', 9, 10), 0);
  assert.equal(nextTabIndex('ArrowLeft', 0, 10), 9);
  assert.equal(nextTabIndex('ArrowRight', 2, 10), 3);
  assert.equal(nextTabIndex('Home', 5, 10), 0);
  assert.equal(nextTabIndex('End', 5, 10), 9);
  assert.equal(nextTabIndex('a', 5, 10), null);
  assert.equal(nextTabIndex('Enter', 5, 10), null);
  assert.equal(nextTabIndex('ArrowRight', 0, 0), null);
});

test('global shortcuts never steal Space/Enter from a focused control or typing fields', () => {
  assert.equal(shouldIgnoreShortcut('INPUT', '', false, ' '), true);
  assert.equal(shouldIgnoreShortcut('TEXTAREA', '', false, 'r'), true);
  assert.equal(shouldIgnoreShortcut('SELECT', '', false, 'r'), true);
  assert.equal(shouldIgnoreShortcut('DIV', '', true, 'r'), true, 'contenteditable');
  assert.equal(shouldIgnoreShortcut('BUTTON', '', false, ' '), true, 'Space activates the focused button');
  assert.equal(shouldIgnoreShortcut('BUTTON', 'tab', false, ' '), true);
  assert.equal(shouldIgnoreShortcut('DIV', 'switch', false, ' '), true);
  assert.equal(shouldIgnoreShortcut('A', '', false, 'enter'), true);
  assert.equal(shouldIgnoreShortcut('BUTTON', '', false, 'r'), false, 'letter shortcuts still work with a button focused');
  assert.equal(shouldIgnoreShortcut('BODY', '', false, ' '), false, 'Space = play when nothing interactive is focused');
});

test('piano roll: default/legacy clip colour follows the theme, custom colours are kept', () => {
  const colors = { midi: '#2F6FAE' };
  assert.equal(clipNoteColor('#6FA8DC', colors), '#2F6FAE');
  assert.equal(clipNoteColor('#6fa8dc', colors), '#2F6FAE');
  assert.equal(clipNoteColor(undefined, colors), '#2F6FAE');
  assert.equal(clipNoteColor('#FF00AA', colors), '#FF00AA');
});
