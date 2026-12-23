// @vitest-environment jsdom
// The splash paints before the stylesheet bundle, so the pre-CSS script must apply the window's
// theme to the root; the real theme then takes the inline variables over.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

const script = fs.readFileSync(path.resolve('src/renderer/public/theme-boot.js'), 'utf8');

function run(theme?: unknown) {
  (window as unknown as { piDesktop?: unknown }).piDesktop = theme ? { boot: { theme } } : { boot: {} };
  new Function(script)();
}

afterEach(() => {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('data-palette');
  document.documentElement.style.removeProperty('--background');
  document.documentElement.style.removeProperty('--primary');
  delete (window as unknown as { piDesktop?: unknown }).piDesktop;
});

it('applies the boot theme before the stylesheet exists', () => {
  run({ dark: true, palette: 'blue', background: '#161c26', primary: '#60a5fa' });
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  expect(document.documentElement.dataset.palette).toBe('blue');
  expect(document.documentElement.style.getPropertyValue('--primary')).toBe('#60a5fa');
  expect(document.documentElement.style.getPropertyValue('--background')).toBe('#161c26');
});

it('starts with the blue palette', async () => {
  const { DEFAULT_SETTINGS } = await import('@shared/settings');
  const { applyTheme } = await import('@/lib/theme');
  expect(DEFAULT_SETTINGS.palette).toBe('blue');
  applyTheme({ resolvedTheme: 'light' });
  expect(document.documentElement.dataset.palette).toBe('blue');
});

it('leaves the document alone when the host sent no theme', () => {
  run();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
  expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
});

it('hands the inline variables back to the stylesheet', async () => {
  const { applyTheme } = await import('@/lib/theme');
  document.documentElement.style.setProperty('--primary', '#60a5fa');
  applyTheme({ resolvedTheme: 'dark', palette: 'green' });
  expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  expect(document.documentElement.dataset.palette).toBe('green');
});

it('applies separate interface and conversation content font sizes', async () => {
  const { applyTheme } = await import('@/lib/theme');
  applyTheme({ resolvedTheme: 'light', palette: 'default', fontSize: 16, contentFontSize: 20 });
  const style = document.documentElement.style;
  expect(style.getPropertyValue('--ui-font-size')).toBe('16px');
  expect(Number(style.getPropertyValue('--font-scale'))).toBeCloseTo(16 / 14);
  expect(style.getPropertyValue('--content-font-size')).toBe('20px');
  expect(Number(style.getPropertyValue('--content-font-scale'))).toBeCloseTo(20 / 14);
});
