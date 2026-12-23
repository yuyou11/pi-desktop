// @vitest-environment jsdom
// A windowed conversation measures its mounted rows after paint. When the reader is following the
// newest message, those layout corrections must not walk the view up away from the bottom.
import './renderer-dom';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';
import { TooltipProvider } from '../src/renderer/src/components/ui/tooltip';
import { emptySession } from '../src/renderer/src/store/transcript';
import { forgetScroll } from '../src/renderer/src/store/scroll';
import { clearRowHeights, TRANSCRIPT_WINDOW_AFTER } from '../src/renderer/src/lib/transcript-window';
import type { SessionView } from '../src/renderer/src/store/types';

const { Transcript } = await import('../src/renderer/src/components/thread/Transcript');

const viewport = 200;
const contentHeight = 10_000;
const measuredRow = 60;
let scrollTopValue = 0;
let rowHeights = new Map<string, number>();
let scrollWrites: number[] = [];
let restoreLayout = () => {};

function findDescriptor(prop: PropertyKey) {
  for (let proto: object | null = Element.prototype; proto; proto = Object.getPrototypeOf(proto)) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, prop);
    if (descriptor) return { proto, descriptor };
  }
  throw new Error(`Missing ${String(prop)} descriptor`);
}

function installLayout() {
  const isScroller = (el: Element) => el.classList.contains('overflow-y-auto');
  const saved = {
    scrollTop: findDescriptor('scrollTop'),
    clientHeight: findDescriptor('clientHeight'),
    scrollHeight: findDescriptor('scrollHeight'),
  };
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return isScroller(this) ? scrollTopValue : (saved.scrollTop.descriptor.get?.call(this) ?? 0);
    },
    set(this: Element, value: number) {
      if (isScroller(this)) {
        scrollTopValue = Math.max(0, Math.min(Number(value), Math.max(0, contentHeight - viewport)));
        scrollWrites.push(scrollTopValue);
      } else saved.scrollTop.descriptor.set?.call(this, value);
    },
  });
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: Element) {
      return isScroller(this) ? viewport : (saved.clientHeight.descriptor.get?.call(this) ?? 0);
    },
  });
  Object.defineProperty(Element.prototype, 'scrollHeight', {
    configurable: true,
    get(this: Element) {
      return isScroller(this) ? contentHeight : (saved.scrollHeight.descriptor.get?.call(this) ?? 0);
    },
  });
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (isScroller(this)) return new DOMRect(0, 0, 600, viewport);
    // Every mounted row sits above the viewport (its real height is smaller than the estimate).
    if (this.dataset.itemKey) return new DOMRect(0, -100, 600, rowHeights.get(this.dataset.itemKey) ?? measuredRow);
    return new DOMRect(0, 0, 0, 0);
  });
  return () => {
    rect.mockRestore();
    for (const [prop, { proto, descriptor }] of Object.entries(saved)) Object.defineProperty(proto, prop, descriptor);
  };
}

function session(): SessionView {
  const meta = { id: 'windowed-scroll', cwd: '/p', title: 'Long', kind: 'code' } as SessionMeta;
  const s = emptySession(meta);
  s.loaded = true;
  s.items = Array.from({ length: TRANSCRIPT_WINDOW_AFTER + 10 }, (_, i) => ({
    kind: 'text' as const,
    key: `t${i}`,
    text: `${i}:${'x'.repeat(299)}`,
    live: false,
  }));
  return s;
}

beforeEach(() => {
  scrollTopValue = 0;
  rowHeights = new Map();
  scrollWrites = [];
  clearRowHeights();
  forgetScroll('windowed-scroll');
  restoreLayout = installLayout();
});

afterEach(() => {
  restoreLayout();
  clearRowHeights();
  forgetScroll('windowed-scroll');
});

it('keeps a following windowed transcript pinned after rows are measured', async () => {
  const s = session();
  const { rerender } = render(
    <TooltipProvider>
      <Transcript s={s} />
    </TooltipProvider>,
  );
  const scroller = document.querySelector('.overflow-y-auto') as HTMLDivElement;
  expect(scroller.scrollTop).toBe(contentHeight - viewport);

  // Let the first window mount and settle before testing a layout correction above the viewport.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
  expect(scroller.scrollTop).toBe(contentHeight - viewport);

  // A mounted row above the viewport is re-measured one pixel shorter. Nothing else moves; the
  // measurement alone must not pull the view up from the bottom it is following.
  const target = s.items.find((item) => item.key === 't70')!;
  rowHeights.set(target.key, measuredRow - 1);
  s.items = s.items.map((item) => (item === target ? { ...item } : item));
  scrollWrites = [];
  rerender(
    <TooltipProvider>
      <Transcript s={s} />
    </TooltipProvider>,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(scroller.scrollTop).toBe(contentHeight - viewport);
  expect(scrollWrites.length).toBeGreaterThan(0);
  expect(Math.min(...scrollWrites)).toBe(contentHeight - viewport);
});
