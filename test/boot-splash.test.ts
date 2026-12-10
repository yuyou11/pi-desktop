// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The fade length is a coupling with the CSS in index.html; the test pins it the way the CSS has it.
const FADE_MS = 300;

function mountSplash() {
  const splash = document.createElement('div');
  splash.id = 'boot-splash';
  document.body.append(splash);
  return splash;
}

/** The module keeps "already lifted" state, so every test gets a fresh copy of it. */
async function loadSplash() {
  vi.resetModules();
  return import('../src/renderer/src/lib/splash');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('boot splash', () => {
  it('fades the splash out, then drops it from the page', async () => {
    const splash = mountSplash();
    const { liftBootSplash } = await loadSplash();

    liftBootSplash();
    expect(splash.dataset.hidden).toBe('');
    // It stays in the page while it fades, so the fade is visible.
    expect(splash.isConnected).toBe(true);

    vi.advanceTimersByTime(FADE_MS - 1);
    expect(splash.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(splash.isConnected).toBe(false);
  });

  it('leaves pages that have no splash alone: the settings and side windows', async () => {
    const { liftBootSplash } = await loadSplash();
    expect(() => liftBootSplash()).not.toThrow();
  });

  it('lifts once, so a remount cannot start a second fade', async () => {
    const splash = mountSplash();
    const { liftBootSplash } = await loadSplash();
    liftBootSplash();
    delete splash.dataset.hidden;

    liftBootSplash();
    expect(splash.dataset.hidden).toBeUndefined();
  });
});
