// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import type { ConnectorInfo, CustomizeCatalog, SessionMeta } from '@shared/protocol';
import type { MinutesRecording } from '@shared/minutes';

const { AttachMenu } = await import('../src/renderer/src/components/composer/AttachMenu');
const { CodeComposer } = await import('../src/renderer/src/components/composer/Composers');
const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip');
const { getApp, setApp } = await import('../src/renderer/src/store/app');
const { drafts, getDraft, sessionDraftKey, useDrafts } = await import('../src/renderer/src/store/drafts');
const { emptySession } = await import('../src/renderer/src/store/transcript');

const connector = (name: string, scope: ConnectorInfo['scope'], enabled: boolean): ConnectorInfo => ({
  name,
  scope,
  overridden: false,
  transport: 'http',
  target: `https://${name}.example/mcp`,
  pairs: [],
  enabled,
  chatAvailable: false,
  exposure: 'codemode',
  tools: [],
});

let connectors: ConnectorInfo[];

beforeEach(() => {
  connectors = [connector('docs', 'user', true), connector('local', 'project', false)];
  invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'customize:connectors') return connectors;
    if (channel === 'customize:connectorSetEnabled') {
      const [name, , enabled] = args;
      connectors = connectors.map((item) => (item.name === name ? { ...item, enabled: Boolean(enabled) } : item));
      return { connectors } as CustomizeCatalog;
    }
    if (channel === 'attachments:pick') return { attachments: [], errors: [] };
    return undefined;
  });
  setApp((st) => {
    st.view = 'code';
    st.prefs.project = '/project';
    st.current = null;
    st.sessions = {};
  });
  useDrafts.setState({ drafts: {}, active: null });
  drafts.activate('welcome:code:/project');
});

it('opens from the plus button, attaches files and toggles the project MCP services', async () => {
  render(
    <TooltipProvider>
      <AttachMenu />
    </TooltipProvider>,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: 'Files, recordings and MCP services' }), { key: 'Enter' });
  const docs = await screen.findByRole('menuitemcheckbox', { name: 'docs' });
  const local = screen.getByRole('menuitemcheckbox', { name: 'local' });
  expect(docs.getAttribute('aria-checked')).toBe('true');
  expect(local.getAttribute('aria-checked')).toBe('false');
  expect(invoke).toHaveBeenCalledWith('customize:connectors', '/project');

  fireEvent.click(docs);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('customize:connectorSetEnabled', 'docs', 'user', false, '/project'),
  );
  await waitFor(() => expect(docs.getAttribute('aria-checked')).toBe('false'));
  // Toggling keeps the menu open for the next switch.
  expect(screen.getByRole('menuitemcheckbox', { name: 'local' })).toBeTruthy();

  fireEvent.click(screen.getByRole('menuitem', { name: 'Add files' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('attachments:pick'));
  expect(getApp().prefs.project).toBe('/project');
});

it('uses a history session project instead of the selected new-session project', async () => {
  const meta = {
    id: 'history',
    kind: 'code',
    title: 'History',
    cwd: '/history',
    projectPath: '/history',
  } as SessionMeta;
  setApp((st) => {
    st.view = 'code';
    st.prefs.project = '/new-project';
    st.current = meta.id;
    st.sessions = { [meta.id]: emptySession(meta) };
  });
  drafts.activate(sessionDraftKey(meta.id));
  render(
    <TooltipProvider>
      <CodeComposer />
    </TooltipProvider>,
  );
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('customize:connectors', '/history'));
});

it('has no project-level MCP services for Work or Chat', async () => {
  setApp((st) => {
    st.view = 'work';
    st.prefs.project = '/code-project';
    st.current = null;
  });
  render(
    <TooltipProvider>
      <AttachMenu />
    </TooltipProvider>,
  );
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('customize:connectors', null));
});

it('lists recording files in a submenu and attaches only their recognized text', async () => {
  const recording: MinutesRecording = {
    id: 'min_1',
    title: 'Weekly sync',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_065_000,
    endedAt: 1_700_000_065_000,
    durationMs: 65_000,
    status: 'saved',
    text: 'Recognized meeting words',
  };
  invoke.mockImplementation(async (channel) => {
    if (channel === 'customize:connectors') return [];
    if (channel === 'minutes:list') return [recording];
    return undefined;
  });
  render(
    <TooltipProvider>
      <AttachMenu />
    </TooltipProvider>,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: 'Files, recordings and MCP services' }), { key: 'Enter' });
  const submenu = await screen.findByRole('menuitem', { name: 'Recording files' });
  fireEvent.keyDown(submenu, { key: 'ArrowRight' });
  const item = await screen.findByRole('menuitem', { name: /Weekly sync/ });
  expect(invoke).toHaveBeenCalledWith('minutes:list');
  fireEvent.click(item);
  await waitFor(() => {
    expect(getDraft('welcome:code:/project').references).toMatchObject([
      {
        kind: 'recording',
        title: 'Weekly sync',
        recordingId: 'min_1',
        path: '',
        text: 'Recognized meeting words',
      },
    ]);
  });
});
