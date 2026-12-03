// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import type { SessionMeta } from '../src/shared/protocol';
import { workspaceHttpUrl } from '../src/shared/workspace-web';

const { ConversationText } = await import('../src/renderer/src/components/common/ConversationLink');
const { Markdown } = await import('../src/renderer/src/components/common/Markdown');
const { getApp, setApp } = await import('../src/renderer/src/store/app');
const { emptySession } = await import('../src/renderer/src/store/transcript');
const { openConversationLink, openNewWorkspaceTab } = await import('../src/renderer/src/store/actions');
const meta = { id: 'browser-test', kind: 'work', cwd: '/tmp' } as SessionMeta;
const url = 'http://localhost:3000/demo';
const session = () => getApp().sessions[meta.id];

beforeEach(() => {
  invoke.mockResolvedValue(undefined);
  setApp((state) => {
    state.settings = {};
    state.current = meta.id;
    state.sessions = { [meta.id]: emptySession(meta) };
    state.sessions[meta.id].workspaceHidden = true;
  });
});

it('opens a Markdown link in the owning workspace and reuses the tab without closing an open plus tab', async () => {
  render(<Markdown sessionId={meta.id} text={`[Demo](${url})`} />);
  fireEvent.click(screen.getByRole('link', { name: 'Demo' }));
  expect(session().workspaceHidden).toBe(false);
  const [tab] = session().workspaceResources;
  expect(tab).toMatchObject({ kind: 'web', url });
  expect(session().activeTab).toBe(tab.id);
  openNewWorkspaceTab(meta.id);
  await openConversationLink(url, meta.id);
  expect(session().workspaceResources).toHaveLength(1);
  expect(session().workspaceNewOpen).toBe(true);
  expect(session().activeTab).toBe(tab.id);
  expect(invoke).not.toHaveBeenCalled();
});

it('routes a plain URL from a user message without its surrounding punctuation', () => {
  const text = `请检查（${url}），然后告诉我结果。`;
  const { container } = render(<ConversationText sid={meta.id} text={text} />);
  expect(container.textContent).toBe(text);
  fireEvent.click(screen.getByRole('link', { name: url }));
  expect(session().workspaceResources[0]).toMatchObject({ kind: 'web', url });
});

it('honors the system setting and a one-off override', () => {
  render(<Markdown sessionId={meta.id} text={`[Demo](${url})`} />);
  const link = screen.getByRole('link', { name: 'Demo' });
  fireEvent.click(link, { metaKey: true });
  setApp((state) => void (state.settings.sessionLinkBrowser = 'system'));
  fireEvent.click(link);
  expect(invoke.mock.calls).toEqual([
    ['app:openExternal', url],
    ['app:openExternal', url],
  ]);
  expect(session().workspaceResources).toHaveLength(0);
});

it('does not put non-web schemes or credentials in browser tabs', async () => {
  for (const href of ['file:///etc/passwd', 'javascript:alert(1)', 'https://user:secret@example.com/']) {
    expect(workspaceHttpUrl(href)).toBeNull();
    await openConversationLink(href, meta.id);
  }
  expect(session().workspaceResources).toHaveLength(0);
  expect(invoke).not.toHaveBeenCalled();
});
