// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { pageStep } from '../src/main/browser-task';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it('shows only supported visible controls, never exposes field values, and rechecks references before use', () => {
  document.body.innerHTML = `
    <h1>Local test form</h1>
    <label>Name <input value="already entered"></label>
    <input aria-label="Password" type="password" value="secret">
    <input aria-label="Hidden" style="visibility:hidden">
    <input aria-label="File" type="file">
    <textarea aria-label="Notes"></textarea>
    <button disabled>Disabled</button>
    <button>Confirm</button>
  `;
  // jsdom does not calculate box geometry.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  const snapshot = pageStep({ action: 'snapshot', epoch: 'one' });
  expect(snapshot?.text).toEqual(['Local test form']);
  expect(snapshot?.controls).toEqual([
    { ref: 'one:1', label: 'Name', action: 'fill' },
    { ref: 'one:2', label: 'Notes', action: 'fill' },
    { ref: 'one:3', label: 'Confirm', action: 'click' },
  ]);
  expect(JSON.stringify(snapshot)).not.toContain('already entered');
  const name = document.querySelector('input')!;
  const events: string[] = [];
  for (const type of ['input', 'change']) name.addEventListener(type, (event) => events.push(event.type));
  pageStep({ action: 'fill', epoch: 'one', ref: 'one:1', text: 'test' });
  expect(name.value).toBe('test');
  expect(events).toEqual(['input', 'change']);
  pageStep({ action: 'fill', epoch: 'one', ref: 'one:2', text: 'note' });
  expect(document.querySelector('textarea')?.value).toBe('note');
  const button = document.querySelector('button:not(:disabled)')!;
  const click = vi.fn<() => void>();
  button.addEventListener('click', click);
  expect(() => pageStep({ action: 'fill', epoch: 'one', ref: 'one:3', text: 'no' })).toThrow(/does not match/);
  pageStep({ action: 'click', epoch: 'one', ref: 'one:3' });
  expect(click).toHaveBeenCalledOnce();
  name.type = 'password';
  button.remove();
  for (const ref of ['one:1', 'one:3']) {
    expect(() => pageStep({ action: 'click', epoch: 'one', ref })).toThrow(/unavailable/);
  }
  pageStep({ action: 'snapshot', epoch: 'two' });
  expect(() => pageStep({ action: 'fill', epoch: 'two', ref: 'one:2', text: 'no' })).toThrow(/unavailable/);
});
