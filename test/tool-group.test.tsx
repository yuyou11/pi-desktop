// @vitest-environment jsdom
import './renderer-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '@shared/protocol';
import { GroupItem } from '@/components/thread/Items';
import type { ViewMode } from '@/lib/constants';
import { setApp, updateSession, useApp } from '@/store/app';
import { applyPiEvent, applyViewMode, emptySession, replay } from '@/store/transcript';
import type { SessionView } from '@/store/types';

const meta = { id: 'tool-group', cwd: '/project', title: 'Test', kind: 'code' } as SessionMeta;

function addRead(session: SessionView, n: number) {
  const tool = { toolCallId: `read-${n}`, toolName: 'read' };
  applyPiEvent(session, { type: 'tool_execution_start', ...tool, args: { path: `file-${n}.txt` } }, 'normal');
  applyPiEvent(session, { type: 'tool_execution_end', ...tool, result: { content: [] } }, 'normal');
}

function renderGroups(session: SessionView, view: ViewMode) {
  setApp((state) => {
    state.sessions[meta.id] = session;
  });
  function Groups() {
    const items = useApp((state) => state.sessions[meta.id]?.items);
    return items?.map((item) =>
      item.kind === 'group' ? <GroupItem key={item.key} sid={meta.id} item={item} view={view} /> : null,
    );
  }
  render(<Groups />);
}

function renderGroup(count: number) {
  const session = emptySession(meta);
  for (let n = 1; n <= count; n++) addRead(session, n);
  renderGroups(session, 'normal');
  const summary = screen.getByTitle(`Read ${count} files`);
  fireEvent.click(summary);
  return summary;
}

const rowNames = (scope: Pick<typeof screen, 'getAllByTitle'> = screen) =>
  scope.getAllByTitle(/^Read file-/).map((row) => row.title);
const reads = (start: number, end: number) =>
  Array.from({ length: end - start + 1 }, (_, i) => `Read file-${start + i}.txt`);
const disclosureContent = (trigger: HTMLElement) =>
  within(document.getElementById(trigger.getAttribute('aria-controls')!)!);
const thoughtParagraphs = (trigger: HTMLElement) =>
  disclosureContent(trigger)
    .getAllByRole('paragraph')
    .map((paragraph) => paragraph.textContent);

function applyThoughtEvent(
  session: SessionView,
  type: 'thinking_start' | 'thinking_delta' | 'thinking_end',
  content?: string,
) {
  if (type === 'thinking_start') {
    applyPiEvent(session, { type: 'message_start', message: { role: 'assistant' } }, 'thinking');
  }
  applyPiEvent(
    session,
    { type: 'message_update', assistantMessageEvent: { type, content, delta: content } },
    'thinking',
  );
}

afterEach(() => {
  setApp((state) => void delete state.sessions[meta.id]);
});

it('shows all tools without an overlay control when the group has exactly ten rows', () => {
  renderGroup(10);
  expect(rowNames()).toEqual(reads(1, 10));
  expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
});

it('previews the latest ten tools and reveals the older rows in order from the overlay control', () => {
  const summary = renderGroup(13);
  const more = screen.getByRole('button', { name: 'Show more (3)' });
  const list = document.getElementById(more.getAttribute('aria-controls')!)!;
  expect(rowNames(within(list))).toEqual(reads(4, 13));
  expect(list.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(more.getAttribute('aria-expanded')).toBe('false');

  fireEvent.click(more);
  const less = screen.getByRole('button', { name: 'Show less' });
  expect(less).toBe(more);
  expect(less.getAttribute('aria-expanded')).toBe('true');
  expect(rowNames(within(list))).toEqual(reads(1, 13));

  fireEvent.click(less);
  expect(rowNames()).toEqual(reads(4, 13));
  fireEvent.click(more);
  fireEvent.click(summary);
  fireEvent.click(summary);
  expect(screen.getByRole('button', { name: 'Show more (3)' })).toBeTruthy();
  expect(rowNames()).toEqual(reads(4, 13));
});

it('keeps the preview on the latest ten rows as new tools arrive', () => {
  renderGroup(10);
  act(() => updateSession(meta.id, (session) => addRead(session, 11)));
  expect(rowNames()).toEqual(reads(2, 11));
  expect(screen.getByRole('button', { name: 'Show more (1)' })).toBeTruthy();
});

it('starts a new group when reasoning resumes after tool calls', () => {
  const session = emptySession(meta);
  applyThoughtEvent(session, 'thinking_start');
  applyThoughtEvent(session, 'thinking_delta', 'Plan the change');
  applyThoughtEvent(session, 'thinking_end', 'Plan the change');
  addRead(session, 1);
  applyThoughtEvent(session, 'thinking_start');
  applyThoughtEvent(session, 'thinking_delta', 'Now verify it');
  applyThoughtEvent(session, 'thinking_end', 'Now verify it');
  addRead(session, 2);

  const groups = session.items.filter((item) => item.kind === 'group');
  expect(groups.map((group) => [group.thoughts.length, group.tools.length])).toEqual([
    [1, 1],
    [1, 1],
  ]);
});

it('keeps the thinking label still while a running tool shimmers', () => {
  const session = emptySession(meta);
  applyThoughtEvent(session, 'thinking_start');
  applyThoughtEvent(session, 'thinking_delta', 'Plan the change');
  applyPiEvent(
    session,
    { type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'read', args: { path: 'file-1.txt' } },
    'normal',
  );
  renderGroups(session, 'normal');

  // The shimmer is applied by CSS from `data-status=running`, so the attribute is what the row must not have.
  const lines = [...document.querySelectorAll('[data-slot="trace-line"]')];
  expect(lines).toHaveLength(2);
  expect(lines[0].querySelector('[data-slot="trace-title"]')?.textContent).toBe('Thinking…');
  expect(lines[0].getAttribute('data-status')).toBeNull();
  expect(lines[1].getAttribute('data-status')).toBe('running');
});

it('starts a new thought disclosure when reasoning resumes after tool calls', () => {
  const clock = vi.spyOn(Date, 'now');
  const thought = (type: Parameters<typeof applyThoughtEvent>[1], content?: string) =>
    act(() => updateSession(meta.id, (session) => applyThoughtEvent(session, type, content)));
  renderGroups(emptySession(meta), 'thinking');
  clock.mockReturnValue(1_000);
  thought('thinking_start');
  thought('thinking_delta', 'Find the file');
  const first = screen.getByRole('button', { name: 'Thinking…', expanded: true });
  expect(screen.getByText('Find the file')).toBeTruthy();
  clock.mockReturnValue(3_000);
  thought('thinking_end', 'Find the file');
  act(() => updateSession(meta.id, (session) => addRead(session, 1)));

  clock.mockReturnValue(20_000);
  thought('thinking_start');
  thought('thinking_delta', 'Review the result');
  const triggers = screen.getAllByRole('button', { name: /^(?:Thought|Thinking)/ });
  expect(triggers).toHaveLength(2);
  expect(triggers[1]).not.toBe(first);
  expect(screen.getByRole('button', { name: 'Thinking…', expanded: true })).toBe(triggers[1]);
  clock.mockReturnValue(23_000);
  thought('thinking_end', 'Review the result');

  expect(screen.getByRole('button', { name: 'Thought · Review the result', expanded: true })).toBe(triggers[1]);
  expect(thoughtParagraphs(triggers[1])).toEqual(['Review the result']);
});

it('keeps the thinking row in the normal view, collapsed until clicked, and streams its text', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const thought = (type: Parameters<typeof applyThoughtEvent>[1], content?: string) =>
    act(() => updateSession(meta.id, (session) => applyThoughtEvent(session, type, content)));
  renderGroups(emptySession(meta), 'normal');

  thought('thinking_start');
  thought('thinking_delta', 'Check the parser');
  const trigger = screen.getByRole('button', { name: 'Thinking…', expanded: false });
  expect(screen.queryByText('Check the parser')).toBeNull();

  fireEvent.click(trigger);
  expect(screen.getByText('Check the parser')).toBeTruthy();
  thought('thinking_delta', ' first');
  expect(screen.getByText('Check the parser first')).toBeTruthy();

  clock.mockReturnValue(4_000);
  thought('thinking_end', 'Check the parser first');
  expect(screen.getByRole('button', { name: 'Thought · the parser first', expanded: true })).toBe(trigger);
});

it.each([
  { type: 'message_end', message: { role: 'assistant', stopReason: 'aborted' } },
  { type: 'agent_settled', aborted: true },
])('keeps partial thoughts and their duration when $type arrives before thinking_end', (event) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const session = emptySession({ ...meta });
  applyPiEvent(session, { type: 'agent_start' }, 'verbose');
  applyThoughtEvent(session, 'thinking_start');
  applyThoughtEvent(session, 'thinking_delta', 'Partial thought');
  clock.mockReturnValue(4_000);
  applyPiEvent(session, event, 'verbose');
  renderGroups(session, 'verbose');

  const trigger = screen.getByRole('button', { name: 'Thought · Partial thought', expanded: true });
  expect(thoughtParagraphs(trigger)).toEqual(['Partial thought']);
  expect(disclosureContent(trigger).getByText('3s')).toBeTruthy();
});

it('updates the default tool fold for a new view without overriding a manual choice', () => {
  const session = emptySession(meta);
  addRead(session, 1);
  applyPiEvent(session, { type: 'message_end', message: { role: 'user', content: 'Read another file' } }, 'normal');
  addRead(session, 2);
  renderGroups(session, 'normal');
  const first = screen.getAllByRole('button', { name: 'Read a file' })[0];
  fireEvent.click(first);
  act(() => updateSession(meta.id, (s) => applyViewMode(s, 'verbose')));
  expect(rowNames()).toEqual(reads(1, 2));
  act(() => updateSession(meta.id, (s) => applyViewMode(s, 'normal')));
  expect(rowNames()).toEqual(reads(1, 1));
});

it('uses rendered height, not segment count, to preview a single long thought', () => {
  const thought = 'One thought that can wrap on narrow screens.';
  const originalStyle = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const style = originalStyle(element);
    if (element.classList.contains('overflow-clip')) style.lineHeight = '20px';
    return style;
  });
  let height = 200;
  let measure = () => {};
  const originalMeasure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.parentElement?.classList.contains('overflow-clip')
      ? new DOMRect(0, 0, 300, height)
      : originalMeasure.call(this);
  });
  vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(function (callback) {
    const observer = { observe() {}, unobserve() {}, disconnect() {} };
    measure = () => callback([], observer);
    return observer;
  });

  const session = emptySession(meta);
  replay(session, [{ role: 'assistant', content: [{ type: 'thinking', thinking: thought }] }], 'verbose');
  renderGroups(session, 'verbose');
  const trigger = screen.getByRole('button', { name: 'Thought · on narrow screens' });
  const scope = disclosureContent(trigger);
  expect(scope.queryByRole('button', { name: 'Show more' })).toBeNull();

  height = 220;
  act(() => measure());
  const more = scope.getByRole('button', { name: 'Show more', expanded: false });
  const viewport = document.getElementById(more.getAttribute('aria-controls')!)!;
  expect(viewport.style.maxHeight).toBe('10lh');
  fireEvent.click(more);
  expect(viewport.style.maxHeight).toBe('');
  fireEvent.click(scope.getByRole('button', { name: 'Show less', expanded: true }));
  expect(viewport.style.maxHeight).toBe('10lh');
  fireEvent.click(more);
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(disclosureContent(trigger).getByRole('button', { name: 'Show more', expanded: false })).toBeTruthy();
});

it('replays one disclosure per tool group without combining thoughts across replies or user turns', () => {
  const session = emptySession(meta);
  replay(
    session,
    [
      { role: 'user', content: 'Check the file' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Find the file' },
          { type: 'toolCall', id: 'read-1', name: 'read', arguments: { path: 'file-1.txt' } },
        ],
      },
      { role: 'toolResult', toolCallId: 'read-1', toolName: 'read', content: [] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Review the result' },
          { type: 'text', text: 'File checked.' },
          { type: 'thinking', thinking: 'Double-check the result' },
        ],
      },
      { role: 'user', content: 'Check another file' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'Find the other file' }] },
    ],
    'verbose',
  );
  renderGroups(session, 'verbose');
  const triggers = screen.getAllByRole('button', { name: /^Thought/, expanded: true });
  expect(triggers.map(thoughtParagraphs)).toEqual([
    ['Find the file'],
    ['Review the result'],
    ['Double-check the result'],
    ['Find the other file'],
  ]);
});
