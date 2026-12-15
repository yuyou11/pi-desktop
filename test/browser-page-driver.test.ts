// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { pageStep } from '../src/main/browser-task';

const rect = (left: number, top: number, width: number, height: number) =>
  ({
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  }) as DOMRect;

afterEach(() => {
  document.body.replaceChildren();
  document.getElementById('__pidesk_pointer')?.remove();
  vi.restoreAllMocks();
});

it('shows only supported visible semantic controls, never exposes field values, and rechecks references before use', () => {
  document.body.innerHTML = `
    <h1>Local test form</h1>
    <label>Name <input value="already entered"></label>
    <input aria-label="Password" type="password" value="secret">
    <input aria-label="Hidden" style="visibility:hidden">
    <input aria-label="File" type="file">
    <textarea aria-label="Notes"></textarea>
    <select aria-label="Plan"><option value="free">Free</option><option value="pro">Pro</option></select>
    <a href="/next">Next page</a>
    <div role="button" aria-label="Open menu">Menu</div>
    <button disabled>Disabled</button>
    <button aria-expanded="false">Confirm</button>
  `;
  // jsdom does not calculate box geometry.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  const snapshot = pageStep({ action: 'snapshot', epoch: 'one' });
  expect(snapshot?.text).toEqual(['Local test form']);
  expect(snapshot?.controls).toEqual([
    { ref: 'one:1', label: 'Name', role: 'textbox', action: 'fill' },
    { ref: 'one:2', label: 'Notes', role: 'textbox', action: 'fill' },
    { ref: 'one:3', label: 'Plan', role: 'combobox', action: 'fill' },
    { ref: 'one:4', label: 'Next page', role: 'link', action: 'click' },
    { ref: 'one:5', label: 'Open menu', role: 'button', action: 'click' },
    { ref: 'one:6', label: 'Confirm', role: 'button', action: 'click', expanded: false },
  ]);
  expect(snapshot?.viewport).toEqual({ width: innerWidth, height: innerHeight });
  expect(JSON.stringify(snapshot)).not.toContain('already entered');

  const name = document.querySelector('input')!;
  const events: string[] = [];
  for (const type of ['input', 'change']) name.addEventListener(type, (event) => events.push(event.type));
  pageStep({ action: 'fill', epoch: 'one', ref: 'one:1', text: 'test' });
  expect(name.value).toBe('test');
  expect(events).toEqual(['input', 'change']);
  pageStep({ action: 'setValue', epoch: 'one', ref: 'one:2', value: 'note' });
  expect(document.querySelector('textarea')?.value).toBe('note');
  const select = document.querySelector('select')!;
  const selectEvents: string[] = [];
  for (const type of ['input', 'change']) select.addEventListener(type, (event) => selectEvents.push(event.type));
  pageStep({ action: 'setValue', epoch: 'one', ref: 'one:3', value: 'pro' });
  expect(select.value).toBe('pro');
  expect(selectEvents).toEqual(['input', 'change']);
  expect(() => pageStep({ action: 'setValue', epoch: 'one', ref: 'one:3', value: 'missing' })).toThrow(
    /matching option/,
  );
  expect(() => pageStep({ action: 'setValue', epoch: 'one', ref: 'one:6', value: 'no' })).toThrow(/does not match/);

  name.type = 'password';
  const button = document.querySelector('button:not(:disabled)')!;
  button.remove();
  for (const ref of ['one:1', 'one:6']) {
    expect(() => pageStep({ action: 'fill', epoch: 'one', ref, text: 'no' })).toThrow(/unavailable/);
  }
  pageStep({ action: 'snapshot', epoch: 'two' });
  expect(() => pageStep({ action: 'setValue', epoch: 'two', ref: 'one:2', value: 'no' })).toThrow(/unavailable/);
});

it('locates refs for real pointer actions and reports secondary action state', () => {
  document.body.innerHTML = `
    <button aria-expanded="false">Menu</button>
    <button aria-expanded="true">Open section</button>
  `;
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(10, 20, 100, 40));
  document.querySelector('button')!.scrollIntoView = vi.fn<() => void>();

  const snapshot = pageStep({ action: 'snapshot', epoch: 'one' });
  expect(snapshot?.controls?.map((control) => control.expanded)).toEqual([false, true]);
  expect(
    pageStep({ action: 'locate', epoch: 'one', ref: 'one:1', require: 'secondary', secondaryAction: 'expand' }),
  ).toEqual({ x: 60, y: 40, noop: false });
  expect(
    pageStep({ action: 'locate', epoch: 'one', ref: 'one:1', require: 'secondary', secondaryAction: 'collapse' }),
  ).toEqual({ x: 60, y: 40, noop: true });
  expect(
    pageStep({ action: 'locate', epoch: 'one', ref: 'one:2', require: 'secondary', secondaryAction: 'contextmenu' }),
  ).toEqual({ x: 60, y: 40, noop: false });
  expect(document.getElementById('__pidesk_pointer')?.style.transform).toBe('translate(60px, 40px)');
  expect(() => pageStep({ action: 'locate', epoch: 'old', ref: 'one:1', require: 'click' })).toThrow(/unavailable/);
});

it('validates coordinate actions and scrolling against the visible viewport', () => {
  const scrollBy = vi.fn<(x: number, y: number) => void>();
  Object.defineProperty(window, 'scrollBy', { value: scrollBy, configurable: true, writable: true });
  expect(pageStep({ action: 'point', x: 12, y: 34, kind: 'click' })).toEqual({ x: 12, y: 34 });
  expect(() => pageStep({ action: 'point', x: innerWidth, y: 10 })).toThrow(/outside the visible page viewport/);
  expect(() => pageStep({ action: 'point', x: 10, y: -1 })).toThrow(/outside the visible page viewport/);
  expect(pageStep({ action: 'drag', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } })).toEqual({
    from: { x: 1, y: 2 },
    to: { x: 3, y: 4 },
  });
  expect(() => pageStep({ action: 'drag', from: { x: 1, y: 2 }, to: { x: innerWidth - 1, y: innerHeight } })).toThrow(
    /outside the visible page viewport/,
  );
  pageStep({ action: 'scroll', direction: 'down', amount: 120 });
  expect(scrollBy).toHaveBeenLastCalledWith(0, 120);
  pageStep({ action: 'scroll', direction: 'up' });
  expect(scrollBy).toHaveBeenLastCalledWith(0, -Math.round(innerHeight * 0.85));
  pageStep({ action: 'scroll', direction: 'right' });
  expect(scrollBy).toHaveBeenLastCalledWith(Math.round(innerWidth * 0.85), 0);
  expect(document.getElementById('__pidesk_pointer')?.style.transform).toBe(
    `translate(${innerWidth / 2}px, ${innerHeight / 2}px)`,
  );
});

it('requires an editable focused element before keyboard typing', () => {
  document.body.innerHTML = `<input aria-label="Name"><input aria-label="Password" type="password">`;
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  expect(() => pageStep({ action: 'typing' })).toThrow(/Focus an editable field/);
  document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.focus();
  expect(pageStep({ action: 'typing' })).toEqual({ ok: true });
  document.querySelector<HTMLInputElement>('input[aria-label="Password"]')!.focus();
  expect(() => pageStep({ action: 'typing' })).toThrow(/Focus an editable field/);
});

it('clears and focuses refs for typing, selects options atomically and reads page content', () => {
  document.body.innerHTML = `
    <a href="/next">Next</a>
    <input aria-label="Name" value="old">
    <select aria-label="Plan" multiple>
      <option value="free">Free</option>
      <option value="pro">Pro</option>
      <option value="team">Team</option>
    </select>
  `;
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  const snapshot = pageStep({ action: 'snapshot', epoch: 'one' });
  const refs = snapshot?.controls?.map((control) => control.ref) ?? [];
  pageStep({ action: 'focus', epoch: 'one', ref: refs[1], clear: true });
  expect(document.querySelector<HTMLInputElement>('input')!.value).toBe('');
  const select = document.querySelector('select')!;
  const events: string[] = [];
  for (const type of ['input', 'change']) select.addEventListener(type, () => events.push(type));
  expect(pageStep({ action: 'selectOption', epoch: 'one', ref: refs[2], values: ['pro', 'Team'] })).toEqual({
    ok: true,
    selected: ['pro', 'team'],
  });
  expect(events).toEqual(['input', 'change']);
  expect(() => pageStep({ action: 'selectOption', epoch: 'one', ref: refs[2], values: ['pro', 'missing'] })).toThrow(
    /no option/,
  );
  expect(Array.from(select.selectedOptions).map((option) => option.value)).toEqual(['pro', 'team']);

  const content = pageStep({ action: 'content' });
  expect(content).toMatchObject({
    url: location.href,
    text: expect.stringContaining('Next'),
    links: [{ text: 'Next', href: `${location.origin}/next` }],
  });
  expect(content?.html).toContain('<select');
  expect(() => pageStep({ action: 'scroll', direction: undefined })).toThrow(/Choose a direction/);
});

it('crops screenshot rects with a margin and scrolls targets into view', () => {
  document.body.innerHTML = `<button>Target</button>`;
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(100, 80, 50, 30));
  const snapshot = pageStep({ action: 'snapshot', epoch: 'one' });
  const ref = snapshot?.controls?.[0]?.ref ?? '';
  expect(ref).toMatch(/:1$/);
  expect(pageStep({ action: 'rect', epoch: 'one', ref })).toEqual({ x: 88, y: 68, width: 74, height: 54 });
  const scrollIntoView = vi.fn<() => void>();
  document.querySelector('button')!.scrollIntoView = scrollIntoView;
  pageStep({ action: 'scroll', epoch: 'one', ref });
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'center' });
});
