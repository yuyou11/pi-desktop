// @vitest-environment jsdom
import './renderer-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HostEvent, PiEvent, SessionMeta } from '../src/shared/protocol';

const frames: (() => void)[] = [];
vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
  frames.push(() => cb(0));
  return frames.length;
});
vi.stubGlobal('cancelAnimationFrame', () => {});

const { handleHostEvent } = await import('../src/renderer/src/store/actions');
const { getApp, setApp } = await import('../src/renderer/src/store/app');
const { emptySession } = await import('../src/renderer/src/store/transcript');

const id = 'stream-coalescing';
const meta = { id, kind: 'chat', title: 'Stream', projectPath: '/chat', cwd: '/chat' } as SessionMeta;
const pi = (event: PiEvent): HostEvent => ({ type: 'pi', sessionId: id, event });
const update = (event: PiEvent) => handleHostEvent(pi(event));
const frame = () => frames.splice(0).forEach((cb) => cb());
const item = () => getApp().sessions[id].items.find((entry) => entry.kind === 'text');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  frames.length = 0;
  setApp((st) => {
    st.sessions = { [id]: emptySession(meta) };
    st.current = id;
  });
});
afterEach(() => vi.useRealTimers());

it('coalesces text deltas and flushes a real event ahead of the stream timer', () => {
  update({ type: 'message_start', message: { role: 'assistant' } });
  update({ type: 'message_update', assistantMessageEvent: { type: 'text_start' } });
  frame();
  expect(item()?.kind === 'text' ? item()!.text : null).toBe('');

  update({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'hello' } });
  frame();
  // A pure delta waits for the coalesced timer instead of rendering on the next frame.
  expect(item()?.kind === 'text' ? item()!.text : null).toBe('');
  vi.advanceTimersByTime(99);
  expect(item()?.kind === 'text' ? item()!.text : null).toBe('');
  vi.advanceTimersByTime(1);
  expect(item()?.kind === 'text' ? item()!.text : null).toBe('hello');

  update({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: ' world' } });
  update({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: 'hello world' } });
  frame();
  expect(item()?.kind === 'text' ? item()!.text : null).toBe('hello world');
  vi.advanceTimersByTime(100);
  expect(item()?.kind === 'text' ? item()!.text : null).toBe('hello world');
});
