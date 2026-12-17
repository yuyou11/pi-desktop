// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let scrollbars: typeof import('../src/renderer/src/lib/scrollbars');
let el: HTMLDivElement;

const pointerEvent = (type: 'pointerdown' | 'pointerup', pointerId = 1) => {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  return event;
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  scrollbars = await import('../src/renderer/src/lib/scrollbars');
  el = document.createElement('div');
  document.body.append(el);
});

afterEach(() => {
  vi.useRealTimers();
  el.remove();
});

describe('automatic scrollbars', () => {
  it('ignores scroll events without recent user input', () => {
    el.dispatchEvent(new Event('scroll'));
    expect(el.hasAttribute('data-scrolling')).toBe(false);
    expect(scrollbars.hasUserScrollIntent(el)).toBe(false);
  });

  it('keeps the scrollbar visible while the pointer stays held during a scrollbar drag', async () => {
    el.dispatchEvent(pointerEvent('pointerdown'));
    el.dispatchEvent(new Event('scroll'));
    expect(el.hasAttribute('data-scrolling')).toBe(true);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(el.hasAttribute('data-scrolling')).toBe(true);

    el.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(500);
    el.dispatchEvent(pointerEvent('pointerup'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(el.hasAttribute('data-scrolling')).toBe(false);
    expect(scrollbars.hasUserScrollIntent(el)).toBe(false);
  });

  it('keeps the bar visible during a held pointer even if the old hide timer fires', async () => {
    el.dispatchEvent(pointerEvent('pointerdown'));
    el.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(800);
    expect(el.hasAttribute('data-scrolling')).toBe(true);
    el.dispatchEvent(pointerEvent('pointerup'));
    await vi.advanceTimersByTimeAsync(100);
    expect(el.hasAttribute('data-scrolling')).toBe(false);
  });
});
