// @vitest-environment jsdom
// A flash belongs to the element it was set on: a child animation ending must not clear it, and a
// timeout covers reduced motion (no animation) or a missing animationend.
import { afterEach, expect, it, vi } from 'vitest';
import { flashElement } from '@/lib/flash';

const animationEnd = (name: string) => {
  const event = new Event('animationend', { bubbles: true });
  Object.defineProperty(event, 'animationName', { value: name });
  return event;
};

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

it('clears on its own animation and ignores descendants and other animations', () => {
  const parent = document.createElement('div');
  const child = document.createElement('span');
  parent.appendChild(child);
  document.body.appendChild(parent);

  flashElement(parent, 'transcript-flash');
  expect(parent.hasAttribute('data-flash')).toBe(true);

  child.dispatchEvent(animationEnd('transcript-flash'));
  expect(parent.hasAttribute('data-flash')).toBe(true);

  parent.dispatchEvent(animationEnd('something-else'));
  expect(parent.hasAttribute('data-flash')).toBe(true);

  parent.dispatchEvent(animationEnd('transcript-flash'));
  expect(parent.hasAttribute('data-flash')).toBe(false);
});

it('clears after the fallback time when no animation ends', () => {
  vi.useFakeTimers();
  const el = document.createElement('div');
  document.body.appendChild(el);

  flashElement(el, 'transcript-flash');
  expect(el.hasAttribute('data-flash')).toBe(true);
  vi.advanceTimersByTime(2500);
  expect(el.hasAttribute('data-flash')).toBe(false);
});
