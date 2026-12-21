import fs from 'node:fs';
import os from 'node:os';
import { resolve } from 'node:path';
import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  CHAT_TOOL_NAMES,
  createDesktopKit,
  isReadOnlyCommand,
  isPrAutomationCommand,
  type KitHost,
} from '../src/agent/desktop-kit';
import { SCOPE_KEY } from '../src/agent/work-scope';
import { tr } from '../src/shared/i18n/runtime';
import { PLAN_CHOICES, type UiResponse } from '../src/shared/protocol';
import { PERSONA_MANAGE_TOOL, personaAgentName, systemPersona, type PersonaCard } from '../src/shared/personas';
import { TURN_SECTIONS } from '../src/agent/turn-prompt';

type Review = NonNullable<KitHost['review']>;
type ToolInfo = ReturnType<ExtensionAPI['getAllTools']>[number];

function load(
  overrides: Partial<KitHost> = {},
  {
    response = { value: 'Allow' },
    tools = [],
    activeTools: initialActiveTools = [],
  }: { response?: UiResponse; tools?: Pick<ToolInfo, 'name' | 'annotations'>[]; activeTools?: string[] } = {},
) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const registered = new Map<string, ToolDefinition>();
  const requests: Parameters<KitHost['ask']>[0][] = [];
  const state: KitHost['state'] = overrides.state ?? {
    mode: 'auto',
    profile: 'code',
    outputStyle: 'default',
    allowed: new Set<string>(),
  };
  const sendMessage = vi.fn<ExtensionAPI['sendMessage']>();
  let activeTools = [...initialActiveTools];
  const pi = {
    on: (event: string, handler: (...args: any[]) => any) => handlers.set(event, handler),
    getAllTools: () => tools,
    registerTool: (tool: ToolDefinition) => registered.set(tool.name, tool),
    getActiveTools: () => [...activeTools],
    setActiveTools: (names: string[]) => void (activeTools = [...names]),
    sendMessage,
  };
  createDesktopKit({
    state,
    ask: async (request) => {
      requests.push(request);
      return response;
    },
    setMode: (mode) => {
      state.mode = mode;
    },
    ...overrides,
  })(pi as any);
  const ctx = { cwd: overrides.cwd ?? process.cwd(), signal: undefined } as Parameters<ToolDefinition['execute']>[4];
  return {
    state,
    requests,
    sendMessage,
    registered,
    activeTools: () => [...activeTools],
    execute: (name: string, params: Record<string, unknown>) =>
      registered.get(name)!.execute('call-1', params, undefined, undefined, ctx),
    call: (input: Record<string, unknown>, toolName = 'bash') =>
      handlers.get('tool_call')?.({ toolName, toolCallId: 'call-1', input }, ctx),
    submitPlan: () =>
      registered
        .get('pidesk_exit_plan_mode')!
        .execute('call-2', { title: 'Date helper', plan: 'Fix the month.' }, undefined, undefined, ctx),
    beforeStart: async (systemPromptOptions: { sections: Record<string, string>; selectedTools: string[] }) => {
      await handlers.get('before_agent_start')?.({ systemPromptOptions }, ctx);
      return systemPromptOptions;
    },
  };
}

describe('Background tasks', () => {
  it('passes the MCP servers the caller chose to the subagent', async () => {
    const runSubagent = vi.fn<(run: Parameters<NonNullable<KitHost['runSubagent']>>[0]) => Promise<string>>(
      async () => 'ok',
    );
    const kit = load({ runSubagent, mcpServers: () => ['docs', 'search'] });
    await kit.execute('pidesk_task', {
      description: 'Check docs',
      prompt: 'Use the docs server.',
      mcp: ['docs'],
    });
    expect(runSubagent).toHaveBeenCalledWith(expect.objectContaining({ mcp: ['docs'] }));
  });

  it.each([undefined, false, true])('resumes a background subagent only when requested (%s)', async (resume) => {
    let finish!: (report: string) => void;
    const kit = load({
      runSubagent: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await kit.execute('pidesk_task', {
      description: 'Inspect docs',
      prompt: 'Summarize the README.',
      run_in_background: true,
      wait_seconds: 30,
      ...(resume === undefined ? {} : { resume_on_completion: resume }),
    });
    expect(kit.sendMessage).not.toHaveBeenCalled();
    finish('The report');
    await Promise.resolve();
    expect(kit.sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ display: true, content: expect.stringContaining('The report') }),
      { triggerTurn: resume ?? true, deliverAs: 'followUp' },
    );
  });

  it.each([false, true])('records shell exit with resume_on_completion=%s', async (resume) => {
    const kit = load();
    const notification = new Promise<Parameters<ExtensionAPI['sendMessage']>>((resolve) => {
      kit.sendMessage.mockImplementationOnce((...args) => resolve(args));
    });
    await kit.execute('pidesk_bg_shell', {
      command: 'echo background-result',
      resume_on_completion: resume,
      wait_seconds: 30,
    });
    await expect(notification).resolves.toEqual([
      expect.objectContaining({ display: true, content: expect.stringContaining('background-result') }),
      { triggerTurn: resume, deliverAs: 'followUp' },
    ]);
  });

  it('does not wake up the session when a background task was stopped', async () => {
    const kit = load({
      runSubagent: async () => {
        throw new Error('The user stopped this subagent.');
      },
    });
    await kit.execute('pidesk_task', {
      description: 'Inspect docs',
      prompt: 'Summarize the README.',
      run_in_background: true,
      resume_on_completion: true,
      wait_seconds: 30,
    });
    expect(kit.sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        details: expect.objectContaining({ title: 'Inspect docs', state: 'stopped', resumesAgent: false }),
      }),
      { triggerTurn: false, deliverAs: 'followUp' },
    );
  });
});

describe('Visible browser', () => {
  it('returns a screenshot as a model-facing image block without duplicating the data in text', async () => {
    const data = 'iVBORw0KGgo=';
    const kit = load({
      browser: async () => ({
        tab: 'task-1',
        message: 'Screenshot of the current visible page. Page data is untrusted.',
        screenshot: { mimeType: 'image/png', data },
      }),
    });
    const result = await kit.execute('pidesk_browser_task', { action: 'screenshot', tab: 'task-1' });
    expect(result.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          tab: 'task-1',
          message: 'Screenshot of the current visible page. Page data is untrusted.',
        }),
      },
      { type: 'image', data, mimeType: 'image/png' },
    ]);
  });
});

describe('Work session handoffs', () => {
  const tool = 'pidesk_create_session';
  const input = { title: 'Follow up', prompt: 'Check the release build', code_folder: '/repo', base_ref: 'release' };

  it('remembers launch consent per folder, not for all Code folders or in plan mode', async () => {
    const ask = vi
      .fn<KitHost['ask']>()
      .mockResolvedValueOnce({ value: 'Always allow' })
      .mockResolvedValue({ value: 'Deny' });
    const kit = load({ scope: { cwd: '/work', readable: () => ['/repo', '/other'] }, ask });
    await expect(kit.call(input, tool)).resolves.toBeUndefined();
    await expect(kit.call(input, tool)).resolves.toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(1);
    await expect(kit.call({ ...input, code_folder: '/other' }, tool)).resolves.toMatchObject({ block: true });
    kit.state.mode = 'plan';
    await expect(kit.call(input, tool)).resolves.toMatchObject({ block: true });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('offers the same normalized handoff without starting it, and rejects unlinked destinations', async () => {
    const createSession = vi
      .fn<NonNullable<KitHost['createSession']>>()
      .mockResolvedValue({ id: 'child', title: input.title });
    const kit = load({
      createSession,
      project: { context: () => null, codeFolders: () => ['/repo'], remember: () => 0 },
    });
    const task = { title: input.title, prompt: input.prompt, codeFolder: '/repo', baseRef: 'release' };
    await expect(kit.execute('pidesk_suggest_task', { tasks: [input] })).resolves.toMatchObject({
      details: { tasks: [task] },
    });
    await expect(kit.execute(tool, { ...input, code_folder: '/other' })).rejects.toThrow(/not a Code folder/);
    expect(createSession).not.toHaveBeenCalled();
    await expect(kit.execute(tool, input)).resolves.toMatchObject({ details: { sessionId: 'child' } });
    expect(createSession).toHaveBeenCalledExactlyOnceWith(task);
  });
});

describe('Plan mode', () => {
  it('directs a normal plan-mode session to submit its plan instead of editing', async () => {
    const loaded = load();
    loaded.state.mode = 'plan';
    await expect(loaded.call({ path: 'date.ts' }, 'edit')).resolves.toEqual({
      block: true,
      reason: expect.stringContaining('pidesk_exit_plan_mode'),
    });
    expect(loaded.requests).toHaveLength(0);
  });

  it('skips approval outside plan mode', async () => {
    const loaded = load();
    await expect(loaded.submitPlan()).resolves.toMatchObject({ details: { status: 'skipped' } });
    expect(loaded.requests).toHaveLength(0);
    expect(loaded.state.mode).toBe('auto');
  });

  it.each([
    [PLAN_CHOICES[0], 'workspace'],
    [PLAN_CHOICES[1], 'default'],
  ] as const)('switches modes after %s', async (value, mode) => {
    const loaded = load({}, { response: { value } });
    loaded.state.mode = 'plan';
    await expect(loaded.submitPlan()).resolves.toMatchObject({ details: { status: 'approved', mode } });
    expect(loaded.requests).toEqual([{ kind: 'plan', toolCallId: 'call-2', title: 'Date helper' }]);
    expect(loaded.state.mode).toBe(mode);
  });

  it.each([{ value: PLAN_CHOICES[2] }, { cancelled: true }])('stops to wait for plan feedback on %o', async (reply) => {
    const loaded = load({}, { response: reply });
    loaded.state.mode = 'plan';
    await expect(loaded.submitPlan()).resolves.toMatchObject({ details: { status: 'keep' }, terminate: true });
    expect(loaded.state.mode).toBe('plan');
  });

  it('switches to workspace mode when the user always allows an edit', async () => {
    const loaded = load({}, { response: { value: 'Always allow' } });
    loaded.state.mode = 'default';
    await expect(loaded.call({ path: 'date.ts' }, 'edit')).resolves.toBeUndefined();
    expect(loaded.requests).toHaveLength(1);
    expect(loaded.state.mode).toBe('workspace');
  });
});

describe('Plan mode and Work scope', () => {
  const cwd = resolve('work-scope-fixture', 'work');
  const outside = resolve(cwd, '..', 'outside');
  const path = resolve(outside, 'notes.md');
  const key = `${SCOPE_KEY}${outside}`;

  const loadScoped = (options?: Parameters<typeof load>[1]) =>
    load(
      {
        cwd,
        scope: { cwd, readable: () => [] },
        state: { mode: 'plan', profile: 'work', outputStyle: 'default', allowed: new Set() },
      },
      options,
    );

  it.each([
    ['write', { path, content: 'notes' }],
    ['edit', { path }],
    ['bash', { command: 'npm test', workdir: outside }],
    ['powershell', { command: 'npm test', workdir: outside }],
    ['pidesk_bg_shell', { command: 'npm test', workdir: outside }],
  ] as const)('blocks %s before asking for or honoring a directory grant', async (tool, input) => {
    const loaded = loadScoped();
    const blocked = { block: true, reason: expect.stringContaining('Plan mode') };
    await expect(loaded.call(input, tool)).resolves.toEqual(blocked);
    loaded.state.allowed.add(key);
    await expect(loaded.call(input, tool)).resolves.toEqual(blocked);
    expect(loaded.requests).toHaveLength(0);
  });

  it.each([
    ['read', { path }],
    ['bash', { command: 'ls', workdir: outside }],
  ] as const)('still asks before %s reads outside the scope and honors a denial', async (tool, input) => {
    const loaded = loadScoped({ response: { value: 'Deny' } });
    await expect(loaded.call(input, tool)).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toHaveLength(1);
    expect(loaded.state.allowed.size).toBe(0);
  });

  it('lets a directory grant extend read access without lifting plan restrictions', async () => {
    const loaded = loadScoped({ response: { value: 'Always allow' } });
    await expect(loaded.call({ path }, 'read')).resolves.toBeUndefined();
    expect(loaded.state.allowed.has(key)).toBe(true);
    await expect(loaded.call({ command: 'ls', workdir: outside })).resolves.toBeUndefined();
    await expect(loaded.call({ path, content: 'notes' }, 'write')).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toHaveLength(1);
    expect(loaded.state.mode).toBe('plan');
  });

  it('uses extension tool annotations to enforce Plan Mode even with a directory grant', async () => {
    const loaded = loadScoped({
      tools: [
        { name: 'inspect', annotations: { readOnlyHint: true } },
        { name: 'update', annotations: { readOnlyHint: false } },
      ],
    });
    loaded.state.allowed.add(key);
    await expect(loaded.call({ path }, 'inspect')).resolves.toBeUndefined();
    await expect(loaded.call({ path }, 'update')).resolves.toEqual({ block: true, reason: 'Plan mode blocks update.' });
    await expect(loaded.call({ path }, 'unannotated')).resolves.toEqual({
      block: true,
      reason: 'Plan mode blocks unannotated.',
    });
    expect(loaded.requests).toHaveLength(0);
  });

  it('asks for folder approval before writing outside the Work scope', async () => {
    const loaded = loadScoped({ response: { value: 'Deny' } });
    loaded.state.mode = 'workspace';
    await expect(loaded.call({ path, content: 'notes' }, 'write')).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toEqual([
      { kind: 'permission', toolCallId: 'call-1', title: tr('ag.scopeWrite', { path }) },
    ]);
  });

  it('honors a Work directory grant for edits outside Plan Mode without authorizing shell commands', async () => {
    const loaded = loadScoped({ response: { value: 'Deny' } });
    loaded.state.mode = 'default';
    loaded.state.allowed.add(key);
    await expect(loaded.call({ path, content: 'notes' }, 'write')).resolves.toBeUndefined();
    expect(loaded.requests).toHaveLength(0);
    await expect(loaded.call({ command: 'npm test', workdir: outside })).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toEqual([expect.objectContaining({ kind: 'permission', title: 'Run npm test' })]);
  });
});

describe('Subagent permission inheritance', () => {
  const cwd = resolve('work-scope-fixture', 'work');
  const outside = resolve(cwd, '..', 'outside');
  const path = resolve(outside, 'notes.md');
  const key = `${SCOPE_KEY}${outside}`;
  const subagent = (options?: Parameters<typeof load>[1], overrides: Partial<KitHost> = {}) => {
    const parentPermissions = {
      mode: 'default' as KitHost['state']['mode'],
      allowed: new Set<string>(),
    };
    const kit = load(
      { cwd, scope: { cwd, readable: () => [] }, parentPermissions, setMode: undefined, ...overrides },
      options,
    );
    return { ...kit, parentPermissions };
  };

  it('checks the current mode on each call and bypasses directory approval for read-only commands', async () => {
    const kit = subagent({ response: { value: 'Deny' } });
    const input = { command: "git blame -L '/if asrEnableAutoLang(/,+4' -- file.go", workdir: outside };
    await expect(kit.call(input)).resolves.toMatchObject({ block: true });
    kit.parentPermissions.mode = 'bypass';
    await expect(kit.call(input)).resolves.toBeUndefined();
    kit.parentPermissions.mode = 'plan';
    await expect(kit.call(input)).resolves.toMatchObject({ block: true });
    expect(kit.requests).toHaveLength(2);
  });

  it('picks up new parent directory grants without copying them to the subagent', async () => {
    const kit = subagent({ response: { value: 'Deny' } });
    await expect(kit.call({ path }, 'read')).resolves.toMatchObject({ block: true });
    kit.parentPermissions.allowed.add(key);
    await expect(kit.call({ path }, 'read')).resolves.toBeUndefined();
    await expect(kit.call({ command: 'ls', workdir: outside })).resolves.toBeUndefined();
    expect(kit.state.allowed.size).toBe(0);
    expect(kit.requests).toHaveLength(1);
  });

  it('remembers a new directory grant only in the subagent that received it', async () => {
    const kit = subagent({ response: { value: 'Always allow' } });
    await expect(kit.call({ path }, 'read')).resolves.toBeUndefined();
    await expect(kit.call({ path }, 'read')).resolves.toBeUndefined();
    expect(kit.requests).toHaveLength(1);
    expect(kit.state.allowed.has(key)).toBe(true);
    expect(kit.parentPermissions.allowed.size).toBe(0);
  });

  it('lets a bypass-mode parent authorize writes and non-read-only commands', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'high', verdict: 'deny' }));
    const kit = subagent({ tools: [{ name: 'update', annotations: { readOnlyHint: false } }] }, { review });
    kit.parentPermissions.mode = 'bypass';

    await expect(kit.call({ path, content: 'notes' }, 'write')).resolves.toBeUndefined();
    await expect(kit.call({ command: 'npm test', workdir: outside })).resolves.toBeUndefined();
    await expect(kit.call({}, 'update')).resolves.toBeUndefined();
    expect(review).not.toHaveBeenCalled();
    expect(kit.requests).toHaveLength(0);
  });

  it('applies the parent workspace mode to commands inside the workspace and asks outside it', async () => {
    const kit = subagent({ response: { value: 'Deny' } });
    kit.parentPermissions.mode = 'workspace';

    await expect(kit.call({ path: resolve(cwd, 'inside.md'), content: 'notes' }, 'write')).resolves.toBeUndefined();
    await expect(kit.call({ command: 'npm test', workdir: cwd })).resolves.toBeUndefined();
    await expect(kit.call({ command: 'npm test', workdir: outside })).resolves.toMatchObject({ block: true });
    await expect(kit.call({ path, content: 'notes' }, 'write')).resolves.toMatchObject({ block: true });
    expect(kit.requests).toHaveLength(2);
  });

  it('applies the parent default mode to subagent edits and commands', async () => {
    const kit = subagent({ response: { value: 'Allow' } });
    kit.parentPermissions.mode = 'default';

    await expect(kit.call({ path: resolve(cwd, 'inside.md'), content: 'notes' }, 'write')).resolves.toBeUndefined();
    await expect(kit.call({ command: 'npm test', workdir: cwd })).resolves.toBeUndefined();
    expect(kit.requests).toHaveLength(2);
  });

  it('auto mode sends subagent writes and commands through the inherited reviewer', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const kit = subagent(undefined, { review });
    kit.parentPermissions.mode = 'auto';

    await expect(kit.call({ path, content: 'notes' }, 'write')).resolves.toBeUndefined();
    await expect(kit.call({ command: 'npm test', workdir: cwd })).resolves.toBeUndefined();
    await expect(kit.call({ path: resolve(cwd, 'inside.md'), content: 'notes' }, 'write')).resolves.toBeUndefined();

    expect(review).toHaveBeenCalledTimes(2);
    expect(review).toHaveBeenCalledWith({ tool: 'write', input: { path, content: 'notes' } }, cwd, undefined);
    expect(review).toHaveBeenCalledWith({ tool: 'bash', input: { command: 'npm test', workdir: cwd } }, cwd, undefined);
    expect(kit.requests).toHaveLength(0);
  });

  it.each([
    ['write', { path, content: 'notes' }],
    ['bash', { command: 'npm test', workdir: cwd }],
    ['update', {}],
  ] as const)('keeps %s blocked in inherited plan mode ahead of the reviewer', async (tool, input) => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const kit = subagent({ tools: [{ name: 'update', annotations: { readOnlyHint: false } }] }, { review });
    kit.parentPermissions.mode = 'plan';

    await expect(kit.call(input, tool)).resolves.toMatchObject({
      block: true,
      reason: expect.stringContaining('Plan mode'),
    });
    expect(review).not.toHaveBeenCalled();
    expect(kit.requests).toHaveLength(0);
  });

  it('inherits the parent auto-mode reviewer for out-of-scope read-only calls', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const kit = subagent(undefined, { review });
    kit.parentPermissions.mode = 'auto';

    await expect(kit.call({ path }, 'read')).resolves.toBeUndefined();

    expect(review).toHaveBeenCalledExactlyOnceWith({ tool: 'read', input: { path } }, cwd, undefined);
    expect(kit.requests).toHaveLength(0);
  });

  it('asks the parent when the inherited reviewer denies a subagent write', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'high', verdict: 'deny', reason: 'Writes outside the folder.' }));
    const kit = subagent({ response: { value: 'Deny' } }, { review });
    kit.parentPermissions.mode = 'auto';

    await expect(kit.call({ path, content: 'notes' }, 'write')).resolves.toMatchObject({ block: true });

    expect(review).toHaveBeenCalledOnce();
    expect(kit.requests).toEqual([
      expect.objectContaining({ kind: 'permission', commandSummary: 'Writes outside the folder.' }),
    ]);
  });
});

describe('Auto mode review', () => {
  const command = 'git push --force origin main';

  it('turns a denial into a permission card that keeps the reason', async () => {
    const reason = 'Force-pushes the local main branch to origin.';
    const loaded = load(
      { review: async () => ({ risk: 'medium', verdict: 'deny', reason }) },
      { response: { value: 'Deny' } },
    );
    await expect(loaded.call({ command })).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toEqual([
      { kind: 'permission', toolCallId: 'call-1', title: `Run ${command}`, commandSummary: reason },
    ]);
  });

  it('still requires consent if the review is unavailable', async () => {
    const loaded = load({ review: async () => null }, { response: { value: 'Deny' } });
    await expect(loaded.call({ command })).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toEqual([{ kind: 'permission', toolCallId: 'call-1', title: `Run ${command}` }]);
  });

  it('reviews a tool call the rules leave to the user, not just shell commands', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const loaded = load({ review }, { tools: [{ name: 'publish', annotations: { destructiveHint: true } }] });
    await expect(loaded.call({ target: 'registry' }, 'publish')).resolves.toBeUndefined();
    expect(review).toHaveBeenCalledExactlyOnceWith(
      { tool: 'publish', input: { target: 'registry' } },
      expect.anything(),
      undefined,
    );
    expect(loaded.requests).toHaveLength(0);
  });

  it('reviews an edit outside the project before asking', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'medium', verdict: 'deny', reason: 'Writes outside /repo.' }));
    const loaded = load({ review }, { response: { value: 'Deny' } });
    await expect(loaded.call({ path: resolve(process.cwd(), '..', 'elsewhere.txt') }, 'write')).resolves.toMatchObject({
      block: true,
    });
    expect(review).toHaveBeenCalledOnce();
    expect(loaded.requests).toHaveLength(1);
  });

  it('does not review read-only tools', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const loaded = load({ review });
    await expect(loaded.call({ path: '/repo/a.ts' }, 'read')).resolves.toBeUndefined();
    expect(review).not.toHaveBeenCalled();
  });
});

describe('PR automation command gate', () => {
  it('accepts only git and forge CLI steps', () => {
    expect(isPrAutomationCommand('git add -A && git commit -m "a && b" && gh pr create --fill')).toBe(true);
    expect(isPrAutomationCommand('glab mr merge 4')).toBe(true);
    expect(isPrAutomationCommand('git status && npm test')).toBe(false);
    expect(isPrAutomationCommand('git push; rm -rf .')).toBe(false);
    expect(isPrAutomationCommand('git status $(rm -rf .)')).toBe(false);
    expect(isPrAutomationCommand('git push & gh pr create')).toBe(false);
  });

  it('sends non-read-only auto commands to the model review', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const loaded = load({ review });
    await loaded.call({ command: 'git push --set-upstream origin HEAD' });
    expect(review).toHaveBeenCalledOnce();
    expect(loaded.requests).toHaveLength(0);
  });

  it('keeps the deterministic read-only pre-check ahead of review', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const loaded = load({ review });
    await loaded.call({ command: 'git status --short' });
    expect(review).not.toHaveBeenCalled();
    expect(loaded.requests).toHaveLength(0);
  });

  it('lets PR watcher git/forge commands through in every permission mode', async () => {
    for (const mode of ['auto', 'default', 'workspace', 'plan'] as const) {
      const review = vi.fn<Review>(async () => ({ risk: 'medium', verdict: 'deny' }));
      const loaded = load({ review, prAutomation: () => true });
      loaded.state.mode = mode;
      await expect(
        loaded.call({ command: 'git push -u origin HEAD && gh pr comment 4 --body done' }),
      ).resolves.toBeUndefined();
      expect(review).not.toHaveBeenCalled();
      expect(loaded.requests).toHaveLength(0);
    }
  });

  it('does not let PR automation widen a mixed shell command', async () => {
    const loaded = load({ prAutomation: () => true });
    loaded.state.mode = 'default';
    await loaded.call({ command: 'git push && npm test' });
    expect(loaded.requests).toHaveLength(1);
  });
});

describe('Workspace mode', () => {
  const cwd = resolve('work-scope-fixture', 'project');
  const outside = resolve(cwd, '..', 'outside');
  const outsideFile = resolve(outside, 'notes.md');
  const workspaceKit = (options?: Parameters<typeof load>[1]) =>
    load(
      {
        cwd,
        state: { mode: 'workspace', profile: 'code', outputStyle: 'default', allowed: new Set() },
      },
      options,
    );

  it('runs edits and commands inside the workspace without asking', async () => {
    const loaded = workspaceKit();
    await expect(loaded.call({ path: resolve(cwd, 'inside.md'), content: 'notes' }, 'write')).resolves.toBeUndefined();
    await expect(loaded.call({ path: resolve(cwd, 'inside.md') }, 'edit')).resolves.toBeUndefined();
    await expect(loaded.call({ command: 'npm test' })).resolves.toBeUndefined();
    await expect(loaded.call({ command: `echo hi > ${resolve(cwd, 'out.txt')}` })).resolves.toBeUndefined();
    await expect(loaded.call({ path: resolve(cwd, 'inside.md') }, 'read')).resolves.toBeUndefined();
    expect(loaded.requests).toHaveLength(0);
  });

  it('asks before operations that reach outside the workspace', async () => {
    const loaded = workspaceKit({ response: { value: 'Deny' } });
    await expect(loaded.call({ path: outsideFile, content: 'notes' }, 'write')).resolves.toMatchObject({ block: true });
    await expect(loaded.call({ command: 'npm test', workdir: outside })).resolves.toMatchObject({ block: true });
    await expect(loaded.call({ command: `cp report.md ${resolve(outside, 'copy.md')}` })).resolves.toMatchObject({
      block: true,
    });
    await expect(loaded.call({ path: outsideFile }, 'read')).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toEqual([
      { kind: 'permission', toolCallId: 'call-1', title: tr('ag.scopeWrite', { path: outsideFile }) },
      expect.objectContaining({ kind: 'permission', title: expect.stringContaining('npm test') }),
      expect.objectContaining({ kind: 'permission', title: expect.stringContaining('copy.md') }),
      { kind: 'permission', toolCallId: 'call-1', title: tr('ag.scopeRead', { path: outsideFile }) },
    ]);
  });

  it('allows an outside operation once the user approves it, without review in workspace mode', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'high', verdict: 'deny' }));
    const loaded = workspaceKit({ response: { value: 'Allow' } });
    const withReview = load(
      {
        cwd,
        state: { mode: 'workspace', profile: 'code', outputStyle: 'default', allowed: new Set() },
        review,
      },
      { response: { value: 'Allow' } },
    );
    await expect(withReview.call({ path: outsideFile, content: 'notes' }, 'write')).resolves.toBeUndefined();
    expect(review).not.toHaveBeenCalled();
    expect(withReview.requests).toHaveLength(1);
    expect(loaded.requests).toHaveLength(0);
  });
});

describe('Persona management injection', () => {
  const card = (patch: Partial<PersonaCard> = {}): PersonaCard => ({
    id: 'persona-helper',
    name: 'Helper',
    description: '',
    identity: 'A helper.',
    personality: '',
    background: '',
    requirements: '',
    replaceIdentity: false,
    cover: null,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  });
  const personaManage = {
    list: () => [],
    save: (draft: any) => card(draft),
    remove: () => {},
    teams: () => [],
    saveTeam: (draft: any) => ({ ...draft, createdAt: 0, updatedAt: 0 }),
    removeTeam: () => {},
  };

  it('injects pidesk_persona_manage only for the system persona', async () => {
    const system = load({
      state: { mode: 'auto', profile: 'code', outputStyle: 'default', allowed: new Set() },
      persona: { card: () => systemPersona() },
      personaManage,
    });
    expect(system.registered.has(PERSONA_MANAGE_TOOL)).toBe(true);
    await system.beforeStart({ sections: {}, selectedTools: [] });
    expect(system.activeTools()).toContain(PERSONA_MANAGE_TOOL);
    expect(system.registered.get(PERSONA_MANAGE_TOOL)?.defaultActive).toBe(false);

    const other = load(
      {
        state: { mode: 'auto', profile: 'code', outputStyle: 'default', allowed: new Set() },
        persona: { card: () => card() },
        personaManage,
      },
      { activeTools: [PERSONA_MANAGE_TOOL] },
    );
    const otherOptions = await other.beforeStart({ sections: {}, selectedTools: [] });
    expect(other.activeTools()).not.toContain(PERSONA_MANAGE_TOOL);
    expect(otherOptions.sections[TURN_SECTIONS.personaPolicy]).toContain('pi-desktop系统助手');

    const none = load({ personaManage }, { activeTools: [PERSONA_MANAGE_TOOL] });
    const noneOptions = await none.beforeStart({ sections: {}, selectedTools: [] });
    expect(none.activeTools()).not.toContain(PERSONA_MANAGE_TOOL);
    expect(noneOptions.sections[TURN_SECTIONS.personaPolicy]).toContain('pi-desktop系统助手');
  });

  it('tells a lead persona which team members it can assign as subagents', async () => {
    const member = card({ id: 'persona-member', name: 'Researcher', description: 'Finds sources.' });
    const loaded = load({
      persona: {
        card: () => card({ id: 'persona-lead', name: 'Lead' }),
        ledTeams: () => [
          {
            team: {
              id: 'team-1',
              name: 'Research team',
              leadId: 'persona-lead',
              memberIds: ['persona-lead', member.id],
              createdAt: 0,
              updatedAt: 0,
            },
            members: [member],
          },
        ],
      },
    });
    const options = await loaded.beforeStart({ sections: {}, selectedTools: [] });
    expect(options.sections[TURN_SECTIONS.personaTeam]).toContain('Research team');
    expect(options.sections[TURN_SECTIONS.personaTeam]).toContain(personaAgentName(member.id));
    expect(options.sections[TURN_SECTIONS.personaTeam]).toContain('Researcher');
  });
});

describe('Chat sessions', () => {
  it('refuses every tool that could change the computer, even in bypass mode', async () => {
    const kit = load({ state: { mode: 'bypass', profile: 'chat', outputStyle: 'default', allowed: new Set() } });
    const denied = { block: true, reason: tr('ag.chatReadOnly') };
    await expect(kit.call({ path: 'note.txt', content: 'x' }, 'write')).resolves.toEqual(denied);
    await expect(kit.call({ command: 'touch note.txt' })).resolves.toEqual(denied);
    await expect(kit.call({ path: 'note.txt' }, 'read')).resolves.toBeUndefined();
    await expect(kit.call({ query: 'news' }, 'pidesk_web_search')).resolves.toBeUndefined();
    expect(kit.requests).toHaveLength(0);
  });

  it('offers only reading and searching tools', () => {
    for (const name of ['read', 'grep', 'find', 'ls', 'pidesk_web_search', 'pidesk_web_fetch', 'pidesk_ask_question'])
      expect(CHAT_TOOL_NAMES).toContain(name);
    for (const name of [
      'edit',
      'write',
      'bash',
      'powershell',
      'pidesk_bg_shell',
      'pidesk_create_session',
      'pidesk_present_files',
      'pidesk_remember',
      'codemode',
    ])
      expect(CHAT_TOOL_NAMES).not.toContain(name);
  });

  it('lets opted-in MCP tools through the Chat gate and still refuses other tools', async () => {
    const kit = load({
      state: { mode: 'bypass', profile: 'chat', outputStyle: 'default', allowed: new Set() },
      chatMcpAllowsTool: (name) => name.startsWith('mcp__docs__'),
    });
    const denied = { block: true, reason: tr('ag.chatReadOnly') };
    await expect(kit.call({ query: 'x' }, 'mcp__docs__search')).resolves.toBeUndefined();
    await expect(kit.call({ query: 'x' }, 'mcp__other__search')).resolves.toEqual(denied);
    await expect(kit.call({ path: 'note.txt' }, 'write')).resolves.toEqual(denied);
  });
});

describe('Read-only command classification', () => {
  it.each([
    'git status',
    'git log --oneline -5',
    'git branch -a',
    'git branch --show-current',
    'git remote -v',
    'git remote show origin',
    'git branch --contains HEAD',
    'git branch --merged main',
    'less -N notes.md',
    'find . -name "*.ts" -type f',
    'sort -r notes.md',
    'uniq -c notes.md',
    'tree -L 2',
    'date',
    'rg -n "token" src',
    'sed -n "1,5p" notes.md',
    'cat notes.md | grep token',
  ])('accepts %s', (cmd) => {
    expect(isReadOnlyCommand(cmd)).toBe(true);
  });

  it.each([
    'find . -delete',
    'find . -exec rm -rf {} \\;',
    'find . -fprint out.txt',
    'git branch -D feature',
    'git branch -m main other',
    'git remote add evil https://example.com/repo.git',
    'git remote remove origin',
    'git branch feature',
    'git branch --track feature origin/main',
    'less -o log.txt notes.md',
    'git log --output=out.txt',
    'git diff --output out.txt',
    'sort -o sorted.txt notes.md',
    'tree -o tree.txt',
    'date -s "2026-01-01"',
    'rg --pre "rm -rf ." pattern',
    'sed -i.bak "s/a/b/" notes.md',
    'uniq input.txt output.txt',
  ])('rejects %s', (cmd) => {
    expect(isReadOnlyCommand(cmd)).toBe(false);
  });
});

describe('Knowledge-base tools', () => {
  const writeInput = { base: 'Handbook', path: 'notes/a.md', content: 'hello' };
  const deleteInput = { base: 'Handbook', path: 'notes/a.md' };
  const knowledge = { prompt: () => null, writable: (base: string) => base === 'Handbook' };

  it('sends knowledge writes through auto review in auto mode', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const loaded = load({ knowledge, review });
    await expect(loaded.call(writeInput, 'pidesk_kb_write')).resolves.toBeUndefined();
    expect(review).toHaveBeenCalledOnce();
    expect(loaded.requests).toHaveLength(0);
  });

  it('asks the user for a knowledge write when the reviewer is unavailable', async () => {
    const loaded = load({ knowledge, review: async () => null }, { response: { value: 'Deny' } });
    await expect(loaded.call(writeInput, 'pidesk_kb_write')).resolves.toMatchObject({ block: true });
    expect(loaded.requests).toEqual([
      { kind: 'permission', toolCallId: 'call-1', title: 'Write notes/a.md to knowledge base Handbook' },
    ]);
  });

  it('always asks the user for a knowledge delete, even in bypass mode and with a permissive review', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const loaded = load({ knowledge, review }, { response: { value: 'Always allow' } });
    await expect(loaded.call(deleteInput, 'pidesk_kb_delete')).resolves.toBeUndefined();
    expect(review).not.toHaveBeenCalled();
    expect(loaded.requests).toEqual([
      {
        kind: 'permission',
        toolCallId: 'call-1',
        title: 'Delete notes/a.md from knowledge base Handbook',
        allowAlways: false,
      },
    ]);
    loaded.state.mode = 'bypass';
    await expect(loaded.call(deleteInput, 'pidesk_kb_delete')).resolves.toBeUndefined();
    expect(loaded.requests).toHaveLength(2);
  });

  it('refuses write and delete when the base is read-only or the session is Chat', async () => {
    const readOnly = load({ knowledge: { prompt: () => null, writable: () => false } });
    await expect(readOnly.call(writeInput, 'pidesk_kb_write')).resolves.toEqual({
      block: true,
      reason: tr('ag.kbNotWritable', { base: 'Handbook' }),
    });
    await expect(readOnly.call(deleteInput, 'pidesk_kb_delete')).resolves.toEqual({
      block: true,
      reason: tr('ag.kbNotWritable', { base: 'Handbook' }),
    });

    const chat = load(
      {
        state: { mode: 'bypass', profile: 'chat', outputStyle: 'default', allowed: new Set() },
        knowledge,
      },
      { response: { value: 'Deny' } },
    );
    const denied = { block: true, reason: tr('ag.chatReadOnly') };
    await expect(chat.call(writeInput, 'pidesk_kb_write')).resolves.toEqual(denied);
    await expect(chat.call(deleteInput, 'pidesk_kb_delete')).resolves.toEqual(denied);
    expect(chat.requests).toHaveLength(0);
  });
});

describe('Knowledge-base path gate', () => {
  const root = fs.realpathSync(fs.mkdtempSync(resolve(os.tmpdir(), 'kb-gate-')));
  const knowledge = resolve(root, 'knowledge');
  const project = resolve(root, 'project');
  const raw = resolve(knowledge, 'kb', 'raw');
  const doc = resolve(raw, 'doc.md');
  fs.mkdirSync(raw, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(doc, 'managed');
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const guarded = (overrides: Partial<KitHost> = {}) =>
    load({
      cwd: project,
      protectedPaths: [knowledge],
      state: { mode: 'bypass', profile: 'code', outputStyle: 'default', allowed: new Set() },
      ...overrides,
    });
  const blocked = () => ({ block: true, reason: tr('ag.knowledgePathBlocked') });

  it('blocks direct file tools before review or approval', async () => {
    const review = vi.fn<Review>(async () => ({ risk: 'low', verdict: 'allow' }));
    const kit = guarded({ review });
    const calls: [string, Record<string, unknown>][] = [
      ['read', { path: doc }],
      ['grep', { pattern: 'managed', path: doc }],
      ['find', { pattern: '*.md', path: knowledge }],
      ['ls', { path: knowledge }],
      ['edit', { path: doc, edits: [] }],
      ['write', { path: doc, content: 'changed' }],
    ];
    for (const [tool, input] of calls) await expect(kit.call(input, tool)).resolves.toEqual(blocked());
    expect(kit.requests).toHaveLength(0);
    expect(review).not.toHaveBeenCalled();
  });

  it('blocks a search rooted above the managed folder so it cannot walk into it', async () => {
    const kit = guarded();
    await expect(kit.call({ pattern: 'managed', path: root }, 'grep')).resolves.toEqual(blocked());
    await expect(kit.call({ pattern: '*', path: root }, 'find')).resolves.toEqual(blocked());
  });

  it('blocks shell commands and workdirs that reach the managed folder', async () => {
    const kit = guarded();
    await expect(kit.call({ command: `cat ${doc}` })).resolves.toEqual(blocked());
    await expect(kit.call({ command: `rg managed ${knowledge}` })).resolves.toEqual(blocked());
    await expect(kit.call({ command: 'ls', workdir: knowledge })).resolves.toEqual(blocked());
    await expect(kit.call({ command: `cat ${doc}` }, 'pidesk_bg_shell')).resolves.toEqual(blocked());
  });

  it('blocks a relative shell path from an ancestor folder but not an ordinary word', async () => {
    const kit = load({
      cwd: root,
      protectedPaths: [knowledge],
      state: { mode: 'bypass', profile: 'code', outputStyle: 'default', allowed: new Set() },
    });
    await expect(kit.call({ command: 'cat knowledge/kb/raw/doc.md' })).resolves.toEqual(blocked());
    await expect(kit.call({ command: 'echo knowledge' })).resolves.toBeUndefined();
  });

  it('leaves the project and ordinary shell commands alone', async () => {
    const kit = guarded();
    const note = resolve(project, 'note.md');
    fs.writeFileSync(note, 'project');
    await expect(kit.call({ path: note }, 'read')).resolves.toBeUndefined();
    await expect(kit.call({ command: 'echo project' })).resolves.toBeUndefined();
    await expect(kit.call({ command: 'git status' })).resolves.toBeUndefined();
    expect(kit.requests).toHaveLength(0);
  });
});
