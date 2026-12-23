// @vitest-environment jsdom
// A streaming answer follows the bottom only until its top reaches the viewport top; after that
// new chunks must not drag the reader down, until the reader asks for the newest message again.
import './renderer-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';
import { TooltipProvider } from '../src/renderer/src/components/ui/tooltip';
import { emptySession } from '../src/renderer/src/store/transcript';
import type { SessionView } from '../src/renderer/src/store/types';

const { Transcript } = await import('../src/renderer/src/components/thread/Transcript');

const meta = { id: 'scroll-test', cwd: '/p', title: 'Scroll', kind: 'code' } as SessionMeta;
const viewport = 200;
const answerTop = 250;
let contentHeight = 300;
let scrollTopValue = 0;
let liveKey = 'a1';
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
      if (isScroller(this))
        scrollTopValue = Math.max(0, Math.min(Number(value), Math.max(0, contentHeight - viewport)));
      else saved.scrollTop.descriptor.set?.call(this, value);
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
    if (this.dataset.itemKey === liveKey)
      return new DOMRect(0, answerTop - scrollTopValue, 600, Math.max(0, contentHeight - answerTop));
    return new DOMRect(0, 0, 0, 0);
  });
  return () => {
    rect.mockRestore();
    for (const [prop, { proto, descriptor }] of Object.entries(saved)) Object.defineProperty(proto, prop, descriptor);
  };
}

function session(live: string): SessionView {
  const s = emptySession(meta);
  s.loaded = true;
  s.running = true;
  s.items = [
    { kind: 'user', key: 'u1', text: 'Question', attachments: [], entryId: 'e1' },
    { kind: 'text', key: liveKey, text: live, live: true },
  ];
  return s;
}

const conversation = (s: SessionView) => (
  <TooltipProvider>
    <Transcript s={s} />
  </TooltipProvider>
);

beforeEach(() => {
  contentHeight = 300;
  scrollTopValue = 0;
  restoreLayout = installLayout();
});

afterEach(() => {
  restoreLayout();
});

it('stops following a streaming answer when its top reaches the viewport top', () => {
  const { container, rerender } = render(conversation(session('short')));
  const scroller = container.querySelector('.overflow-y-auto') as HTMLDivElement;
  // Short answer: following the bottom keeps the latest chunk in view.
  expect(scroller.scrollTop).toBe(contentHeight - viewport);

  // The answer has grown past the viewport; follow stops with its top at the viewport top.
  contentHeight = 460;
  rerender(conversation(session('grown')));
  expect(scroller.scrollTop).toBe(answerTop);
  expect(screen.getByRole('button', { name: 'Jump to the newest message' })).toBeTruthy();

  // The scroll event caused by our own positioning must not re-attach the follow.
  scroller.dispatchEvent(new Event('scroll'));
  contentHeight = 700;
  rerender(conversation(session('much longer')));
  expect(scroller.scrollTop).toBe(answerTop);
});

it('follows to the bottom again after the reader returns to it', () => {
  const { container, rerender } = render(conversation(session('short')));
  const scroller = container.querySelector('.overflow-y-auto') as HTMLDivElement;
  // End the restore window as a pointer press on the scroll surface does.
  fireEvent.pointerDown(scroller);
  expect(scroller.scrollTop).toBe(contentHeight - viewport);

  // The reader scrolls up while the answer keeps growing: no follow, and no top-pin yet.
  contentHeight = 700;
  scrollTopValue = 0;
  fireEvent.wheel(scroller, { deltaY: -100 });
  scroller.dispatchEvent(new Event('scroll'));
  rerender(conversation(session('long answer')));
  expect(scroller.scrollTop).toBe(0);

  // Back at the bottom: the answer must now be followed as it grows, not pinned to its top.
  scrollTopValue = contentHeight - viewport;
  fireEvent.wheel(scroller, { deltaY: 100 });
  scroller.dispatchEvent(new Event('scroll'));
  expect(scroller.scrollTop).toBe(contentHeight - viewport);

  contentHeight = 800;
  rerender(conversation(session('even longer answer')));
  expect(scroller.scrollTop).toBe(contentHeight - viewport);
  expect(screen.queryByRole('button', { name: 'Jump to the newest message' })).toBeNull();
});
