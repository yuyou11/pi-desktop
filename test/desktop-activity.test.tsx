// @vitest-environment jsdom
import './renderer-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ARTIFACT_MANAGE_TOOL, ARTIFACT_SAVE_ACTION, READ_SESSION_TOOL } from '@shared/desktop-activity';
import type { ContentBlock, SessionMeta } from '@shared/protocol';
import { hasScriptToolRow } from '@shared/script-tools';
import { TODO_TOOL } from '@shared/todo-message';
import { SEND_MESSAGE_TOOL } from '@shared/peer-message';
import { scriptToolResult } from '../src/agent/script-tool-history';
import { GroupItem } from '@/components/thread/Items';
import { getApp, setApp, updateSession, useApp } from '@/store/app';
import { applyPiEvent, emptySession, replay } from '@/store/transcript';
import type { SessionView } from '@/store/types';

const meta = { id: 'desktop-activity', cwd: '/project', title: 'Test', kind: 'code' } as SessionMeta;
const artifact = { id: 'artifact-7', title: 'Design prototype' };
const save = { toolCallId: 'script/1', toolName: ARTIFACT_MANAGE_TOOL, args: { action: ARTIFACT_SAVE_ACTION } };
const read = { toolCallId: 'script/2', toolName: READ_SESSION_TOOL, args: { session_id: 'review' } };
const readResult = { content: [{ type: 'text', text: 'Earlier discussion' }], details: { title: 'Design review' } };
const saveResult = {
  content: [{ type: 'text', text: 'Save output' }],
  details: { artifact: { ...artifact, files: ['index.html'] } },
};
const mcp = { toolCallId: 'mcp', toolName: 'mcp__figma__get_design_context', args: {} };
const script = { toolCallId: 'script', toolName: 'codemode', args: { code: 'return run();' } };
const scriptResult = {
  content: [{ type: 'text', text: 'Script output' }],
  details: {
    calls: [
      { id: save.toolCallId, name: save.toolName, args: '{"action":"save"}', status: 'ok' },
      { id: read.toolCallId, name: read.toolName, args: '{"session_id":"review"}', status: 'ok' },
      { id: mcp.toolCallId, name: mcp.toolName, args: '{}', status: 'ok' },
    ],
  },
};

function renderGroup(s: SessionView) {
  setApp((state) => void (state.sessions[meta.id] = s));
  function Group() {
    const group = useApp((state) => state.sessions[meta.id]?.items.find((item) => item.kind === 'group'));
    return group ? <GroupItem sid={meta.id} item={group} view="normal" /> : null;
  }
  render(<Group />);
}

function start(call: typeof save | typeof read | typeof mcp | typeof script): ContentBlock {
  return { type: 'toolCall', id: call.toolCallId, name: call.toolName, arguments: call.args };
}

afterEach(() => setApp((state) => void delete state.sessions[meta.id]));

function renderCalls(mode: 'direct' | 'script' | 'history') {
  const s = emptySession(meta);
  const nested = { parentToolCallId: script.toolCallId };
  if (mode === 'history') {
    const rows = [
      scriptToolResult({ ...save, result: saveResult }, script.toolCallId, save.args),
      scriptToolResult({ ...read, result: readResult }, script.toolCallId, read.args),
    ];
    replay(
      s,
      [
        { role: 'assistant', content: [start(script)], scriptTools: rows },
        { role: 'toolResult', ...script, ...scriptResult },
      ],
      'normal',
    );
  } else {
    if (mode === 'script') applyPiEvent(s, { type: 'tool_execution_start', ...script }, 'normal');
    for (const [call, result] of [
      [save, saveResult],
      [read, readResult],
    ] as const) {
      const event = mode === 'script' ? { ...call, ...nested } : call;
      applyPiEvent(s, { type: 'tool_execution_start', ...event }, 'normal');
      applyPiEvent(s, { type: 'tool_execution_end', ...event, result }, 'normal');
    }
    if (mode === 'script') applyPiEvent(s, { type: 'tool_execution_end', ...script, result: scriptResult }, 'normal');
    else {
      applyPiEvent(s, { type: 'tool_execution_start', ...mcp }, 'normal');
      applyPiEvent(s, { type: 'tool_execution_end', ...mcp, result: { content: [] } }, 'normal');
    }
  }
  renderGroup(s);
}

it.each(['direct', 'script', 'history'] as const)('uses the same activity rows and Preview action (%s)', (mode) => {
  renderCalls(mode);
  expect(screen.getByText('Saved artifact “Design prototype”')).toBeTruthy();
  expect(screen.getByText('Read session “Design review”')).toBeTruthy();
  expect(screen.queryByText(ARTIFACT_MANAGE_TOOL)).toBeNull();
  const details = screen.getByRole('button', { name: 'Details: Saved artifact “Design prototype”', expanded: false });
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(getApp().sessions[meta.id]?.workspaceResources).toContainEqual(
    expect.objectContaining({
      kind: 'artifact',
      artifactId: artifact.id,
      title: artifact.title,
    }),
  );
  expect(details.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(details);
  expect(screen.getByText(ARTIFACT_MANAGE_TOOL)).toBeTruthy();
  expect(screen.getByText('Save output')).toBeTruthy();
  fireEvent.click(details);
  expect(screen.queryByText(ARTIFACT_MANAGE_TOOL)).toBeNull();
});

it('leaves a direct MCP call in the generic style', () => {
  renderCalls('direct');
  expect(screen.getByTitle(`Used ${mcp.toolName}`)).toBeTruthy();
});

it.each(['script', 'history'] as const)(
  'shows MCP without duplicating Desktop calls inside the script (%s)',
  (mode) => {
    renderCalls(mode);
    const scriptRow = screen.getByTitle(`Ran script: ${mcp.toolName}`);
    fireEvent.click(scriptRow);
    const detail = within(
      scriptRow.parentElement!.querySelector<HTMLElement>('[data-slot=trace-collapsible-content]')!,
    );
    expect(detail.getByText('Ran 1 tool call')).toBeTruthy();
    expect(detail.getByText(mcp.toolName)).toBeTruthy();
    expect(detail.queryByText(READ_SESSION_TOOL)).toBeNull();
    expect(detail.queryByText(ARTIFACT_MANAGE_TOOL)).toBeNull();
  },
);

it('journals only the structured fields needed for rendering script calls', () => {
  expect(scriptToolResult({ ...save, result: saveResult }, script.toolCallId, save.args).result?.details).toEqual({
    artifact,
  });
  expect(scriptToolResult({ ...read, result: readResult }, script.toolCallId, read.args).args).toEqual({});
});

it('does not claim success or offer Preview after an inner call fails, even if Codemode succeeds', () => {
  const s = emptySession(meta);
  const call = { ...save, parentToolCallId: script.toolCallId };
  applyPiEvent(s, { type: 'tool_execution_start', ...script }, 'normal');
  applyPiEvent(s, { type: 'tool_execution_start', ...call }, 'normal');
  renderGroup(s);
  expect(screen.getByRole('button', { name: 'Details: Saving artifact' })).toBeTruthy();
  act(() =>
    updateSession(meta.id, (state) => {
      applyPiEvent(
        state,
        {
          type: 'tool_execution_end',
          ...call,
          isError: true,
          result: { content: [{ type: 'text', text: 'Disk full' }] },
        },
        'normal',
      );
      applyPiEvent(state, { type: 'tool_execution_end', ...script, result: scriptResult }, 'normal');
    }),
  );
  expect(screen.getByText('Saving artifact: Failed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Details: Saving artifact' }));
  expect(screen.getByText('Disk full')).toBeTruthy();
});

it('leaves tools with special presentation and MCP out of the new script rows', () => {
  for (const name of [TODO_TOOL, SEND_MESSAGE_TOOL, 'pidesk_ask_question', 'pidesk_exit_plan_mode', mcp.toolName]) {
    expect(hasScriptToolRow(name)).toBe(false);
  }
});
