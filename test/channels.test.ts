// IM control: what a chat message means, who may send it, and what the bridge does with it.
import fs from 'node:fs';
import { createDecipheriv, createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelService, lastAssistantText } from '../src/agent/channels/service';
import { chunk } from '../src/agent/channels/telegram';
import { messageFromDispatch, parseQQCredentials, splitContent } from '../src/agent/channels/qq';
import { readMessage, readStatus, splitText, WeixinChannel } from '../src/agent/channels/weixin';
import {
  clip,
  formatMcpServers,
  formatPending,
  formatPermissions,
  formatPersonas,
  formatSessions,
  formatWorkplaces,
  helpText,
  interpretPendingReply,
  parseCommand,
  parseSessionList,
  resolvePermissionMode,
  resolvePersona,
} from '../src/agent/channels/commands';
import { Store } from '../src/agent/store';
import { chatAllowed } from '../src/shared/channels';
import {
  PLAN_CHOICES,
  type AgentMessage,
  type HostEvent,
  type UiRequest,
  type UiResponse,
} from '../src/shared/protocol';

describe('parseCommand', () => {
  it('treats plain text as a prompt and a slash as a command', () => {
    expect(parseCommand('修一下登录页')).toEqual({ kind: 'prompt', text: '修一下登录页' });
    expect(parseCommand('/help')).toEqual({ kind: 'help' });
    expect(parseCommand('/start')).toEqual({ kind: 'help' });
    expect(parseCommand('/sessions')).toEqual({ kind: 'sessions', all: false, limit: null });
    expect(parseCommand('/use abc123')).toEqual({ kind: 'bind', session: 'abc123' });
    expect(parseCommand('/new 重构')).toEqual({ kind: 'new', title: '重构' });
    expect(parseCommand('/new')).toEqual({ kind: 'new' });
    expect(parseCommand('/p 解释这个报错')).toEqual({ kind: 'prompt', text: '解释这个报错' });
    expect(parseCommand('/force')).toEqual({ kind: 'force' });
    expect(parseCommand('/force 停止当前任务')).toEqual({ kind: 'force', text: '停止当前任务' });
    expect(parseCommand('/mcp')).toEqual({ kind: 'mcp' });
    expect(parseCommand('/mcp 2')).toEqual({ kind: 'mcp', target: '2' });
  });

  it('reads the session list flags and rejects a bad limit', () => {
    expect(parseCommand('/sessionlist --all')).toEqual({ kind: 'sessions', all: true, limit: null });
    expect(parseCommand('/sessions --limit 3')).toEqual({ kind: 'sessions', all: false, limit: 3 });
    expect(parseCommand('/sessionlist --limit=5 --all')).toEqual({ kind: 'sessions', all: true, limit: 5 });
    expect(parseCommand('/sessionlist --limit 0')).toEqual({ kind: 'usage', name: 'sessionlist' });
    expect(parseCommand('/sessionlist --limit x')).toEqual({ kind: 'usage', name: 'sessionlist' });
  });

  it('parses workspace, permission and persona commands with their aliases', () => {
    expect(parseCommand('/session abc')).toEqual({ kind: 'bind', session: 'abc' });
    expect(parseCommand('/session')).toEqual({ kind: 'bind' });
    expect(parseCommand('/workspace')).toEqual({ kind: 'workplace' });
    expect(parseCommand('/workspace 2')).toEqual({ kind: 'workplace', target: '2' });
    expect(parseCommand('/workspace /tmp/work')).toEqual({ kind: 'workplace', target: '/tmp/work' });
    expect(parseCommand('/ws 1')).toEqual({ kind: 'workplace', target: '1' });
    expect(parseCommand('/workplacelist')).toEqual({ kind: 'workplaces' });
    expect(parseCommand('/workspacelist')).toEqual({ kind: 'workplaces' });
    expect(parseCommand('/wsl')).toEqual({ kind: 'workplaces' });
    expect(parseCommand('/permission')).toEqual({ kind: 'permission' });
    expect(parseCommand('/permission plan')).toEqual({ kind: 'permission', mode: 'plan' });
    expect(parseCommand('/permissionlist')).toEqual({ kind: 'permissions' });
    expect(parseCommand('/permissions')).toEqual({ kind: 'permissions' });
    expect(parseCommand('/persona')).toEqual({ kind: 'persona' });
    expect(parseCommand('/persona none')).toEqual({ kind: 'persona', target: 'none' });
    expect(parseCommand('/personalist')).toEqual({ kind: 'personas' });
    expect(parseCommand('/personas')).toEqual({ kind: 'personas' });
  });

  it('ignores the bot suffix a group adds', () => {
    expect(parseCommand('/use@MyBot 1234')).toEqual({ kind: 'bind', session: '1234' });
    expect(parseCommand('/help@MyBot')).toEqual({ kind: 'help' });
  });

  it('accepts the everyday aliases and rejects a half-typed one', () => {
    expect(parseCommand('/list')).toEqual({ kind: 'sessions', all: false, limit: null });
    expect(parseCommand('/cancel')).toEqual({ kind: 'stop' });
    expect(parseCommand('/approve')).toEqual({ kind: 'answer', approve: true });
    expect(parseCommand('/no')).toEqual({ kind: 'answer', approve: false });
    expect(parseCommand('/nope')).toEqual({ kind: 'unknown', name: 'nope' });
    expect(parseCommand('/dance')).toEqual({ kind: 'unknown', name: 'dance' });
  });

  it('takes plain yes/no and Chinese confirmation words as answers', () => {
    for (const word of ['yes', 'YES!', 'ok', '确认', '同意', '批准', '好的'])
      expect(parseCommand(word)).toEqual({ kind: 'answer', approve: true });
    for (const word of ['no', 'No.', '拒绝', '取消', '不同意'])
      expect(parseCommand(word)).toEqual({ kind: 'answer', approve: false });
    // A sentence that merely starts with one is still a prompt.
    expect(parseCommand('yes please explain')).toEqual({ kind: 'prompt', text: 'yes please explain' });
  });
});

describe('interpretPendingReply', () => {
  const question: UiRequest = {
    id: 'q1',
    kind: 'questions',
    toolCallId: 'call-q',
    title: '重画范围？',
    questions: [
      {
        question: '要重画的范围是哪种？',
        header: '范围',
        multiSelect: false,
        options: [{ label: '主箭头光标（推荐）' }, { label: '主箭头 + 手型指针' }, { label: '整套 Sweet-cursors' }],
      },
    ],
  };

  it('answers a multiple-choice question by option number or label, and keeps anything else as free text', () => {
    expect(interpretPendingReply(question, '1')).toEqual({
      response: { answers: [{ selected: ['主箭头光标（推荐）'] }] },
      label: '主箭头光标（推荐）',
    });
    expect(interpretPendingReply(question, '主箭头光标')?.response).toEqual({
      answers: [{ selected: ['主箭头光标（推荐）'] }],
    });
    expect(interpretPendingReply(question, '2')?.response).toEqual({
      answers: [{ selected: ['主箭头 + 手型指针'] }],
    });
    expect(interpretPendingReply(question, '先只画箭头，其余以后再说')).toEqual({
      response: { answers: [{ selected: [], other: '先只画箭头，其余以后再说' }] },
      label: '先只画箭头，其余以后再说',
    });
  });

  it('accepts several numbers for a multi-select question', () => {
    const multi: UiRequest = {
      id: 'q2',
      kind: 'questions',
      toolCallId: 'call-q2',
      title: '要哪些形状？',
      questions: [
        {
          question: '要哪些形状？',
          header: '形状',
          multiSelect: true,
          options: [{ label: '箭头' }, { label: '手型' }, { label: '等待' }],
        },
      ],
    };
    expect(interpretPendingReply(multi, '1,3')?.response).toEqual({
      answers: [{ selected: ['箭头', '等待'] }],
    });
    expect(interpretPendingReply(multi, '1 2')?.response).toEqual({
      answers: [{ selected: ['箭头', '手型'] }],
    });
    expect(interpretPendingReply(multi, '箭头、等待')?.response).toEqual({
      answers: [{ selected: ['箭头', '等待'] }],
    });
    expect(interpretPendingReply(multi, '随便')?.response).toEqual({
      answers: [{ selected: [], other: '随便' }],
    });
  });

  it('takes one line (or one number) per question when several are asked', () => {
    const asked: UiRequest = {
      id: 'q3',
      kind: 'questions',
      toolCallId: 'call-q3',
      title: 'Two questions',
      questions: [
        {
          question: 'First?',
          header: 'One',
          multiSelect: false,
          options: [{ label: 'A' }, { label: 'B' }],
        },
        {
          question: 'Second?',
          header: 'Two',
          multiSelect: false,
          options: [{ label: 'C' }, { label: 'D' }],
        },
      ],
    };
    expect(interpretPendingReply(asked, '1\n2')?.response).toEqual({
      answers: [{ selected: ['A'] }, { selected: ['D'] }],
    });
    expect(interpretPendingReply(asked, '2 1')?.response).toEqual({
      answers: [{ selected: ['B'] }, { selected: ['C'] }],
    });
    expect(interpretPendingReply(asked, '1')).toBeUndefined();
  });

  it('answers select, input and editor requests with their option number or the typed text', () => {
    const select: UiRequest = {
      id: 's1',
      kind: 'select',
      title: 'Pick one',
      options: ['Alpha — first', 'Beta — second'],
    };
    expect(interpretPendingReply(select, '2')?.response).toEqual({ value: 'Beta — second' });
    expect(interpretPendingReply(select, 'Alpha')?.response).toEqual({ value: 'Alpha — first' });
    expect(interpretPendingReply(select, 'something else')?.response).toEqual({ value: 'something else' });
    const input: UiRequest = { id: 'i1', kind: 'input', title: 'Name?', placeholder: 'Ada' };
    expect(interpretPendingReply(input, 'no')?.response).toEqual({ value: 'no' });
    const editor: UiRequest = { id: 'e1', kind: 'editor', title: 'Edit' };
    expect(interpretPendingReply(editor, 'line one\nline two')?.response).toEqual({ value: 'line one\nline two' });
  });

  it('numbers permission, plan and confirm choices, including Always allow when available', () => {
    const permission: UiRequest = {
      id: 'p1',
      kind: 'permission',
      toolCallId: 'call-p',
      title: 'Run tests',
    };
    expect(interpretPendingReply(permission, '1')?.response).toEqual({ value: 'Allow' });
    expect(interpretPendingReply(permission, '2')?.response).toEqual({ value: 'Always allow' });
    expect(interpretPendingReply(permission, '3')?.response).toEqual({ value: 'Deny' });
    expect(interpretPendingReply({ ...permission, allowAlways: false }, '2')?.response).toEqual({ value: 'Deny' });
    expect(interpretPendingReply({ ...permission, allowAlways: false }, '随便')?.response).toBeUndefined();
    const plan: UiRequest = { id: 'pl1', kind: 'plan', toolCallId: 'call-plan', title: 'Plan' };
    expect(interpretPendingReply(plan, '1')?.response).toEqual({ value: PLAN_CHOICES[0] });
    expect(interpretPendingReply(plan, '2')?.response).toEqual({ value: PLAN_CHOICES[1] });
    expect(interpretPendingReply(plan, '3')?.response).toEqual({ value: PLAN_CHOICES[2] });
    expect(interpretPendingReply(plan, 'yes')?.response).toEqual({ value: PLAN_CHOICES[1] });
    const confirm: UiRequest = { id: 'c1', kind: 'confirm', title: 'Restart?', message: 'Unsaved work is lost.' };
    expect(interpretPendingReply(confirm, '1')?.response).toEqual({ confirmed: true });
    expect(interpretPendingReply(confirm, '2')?.response).toEqual({ confirmed: false });
  });
});

describe('chatAllowed', () => {
  it('needs an exact id or @username, and denies everyone when the list is empty', () => {
    expect(chatAllowed([], { id: '42' })).toBe(false);
    expect(chatAllowed(['42'], { id: '42' })).toBe(true);
    expect(chatAllowed(['42'], { id: '420' })).toBe(false);
    expect(chatAllowed(['@shark'], { id: '42', username: 'Shark' })).toBe(true);
    expect(chatAllowed(['42'], { id: '43', username: 'shark' })).toBe(false);
  });
});

describe('replies', () => {
  it('splits a long answer into chat-sized chunks without cutting mid-line when it can', () => {
    const text = Array.from({ length: 10 }, (_, i) => `line ${i} ${'x'.repeat(30)}`).join('\n');
    const parts = chunk(text, 100);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('\n').replace(/\n/g, '')).toContain('line 9');
    expect(parts.every((part) => part.length <= 100)).toBe(true);
  });

  it('numbers sessions with the bound one marked, and scopes the list to a workplace', () => {
    const text = formatSessions(
      [
        { id: 'abcdef12', title: '修 bug', status: 'running' },
        { id: '12345678', title: '', status: 'idle' },
      ],
      'abcdef12',
    );
    expect(text.split('\n')[1]).toContain('1. → abcdef12 修 bug ⏳');
    expect(text.split('\n')[2]).toContain('2.   12345678');
    expect(formatSessions([], undefined)).toContain('/new');
    const scoped = formatSessions([{ id: 'abcdef12', title: 'A', status: 'idle' }], undefined, {
      scope: '/work/a',
      limit: null,
    });
    expect(scoped).toContain('/work/a');
  });

  it('reads the session list flags', () => {
    expect(parseSessionList('')).toEqual({ all: false, limit: null });
    expect(parseSessionList('--all')).toEqual({ all: true, limit: null });
    expect(parseSessionList('--limit 3')).toEqual({ all: false, limit: 3 });
    expect(parseSessionList('--limit=0')).toBeNull();
    expect(parseSessionList('--wat')).toBeNull();
  });

  it('lists workplaces with their kind and the current one marked', () => {
    const text = formatWorkplaces(
      [
        { path: '/work/a', name: 'A', kind: 'work' },
        { path: '/code/b', name: 'B', kind: 'code' },
      ],
      '/code/b',
    );
    expect(text).toContain('1. /work/a');
    expect(text).toContain('2. /code/b');
    expect(text).toContain('Code project');
    expect(text.split('\n')[2]).toContain('(current)');
  });

  it('resolves a permission mode by number, id or the label it showed', () => {
    expect(resolvePermissionMode('1')).toBe('auto');
    expect(resolvePermissionMode('workspace')).toBe('workspace');
    expect(resolvePermissionMode('Workspace edits')).toBe('workspace');
    expect(resolvePermissionMode('nope')).toBeUndefined();
  });

  it('lists permission modes with the current one marked', () => {
    const text = formatPermissions('plan');
    expect(text).toContain('1. Auto (auto)');
    expect(text).toContain('4. Plan (plan)');
    expect(text.split('\n').find((line) => line.includes('(plan)'))).toContain('(current)');
  });

  it('resolves a persona by number, id prefix or exact name', () => {
    const cards = [
      { id: 'persona-architect', name: 'Architect' },
      { id: 'persona-reviewer', name: 'Reviewer' },
    ];
    expect(resolvePersona(cards, '2')).toEqual(cards[1]);
    expect(resolvePersona(cards, 'persona-arch')).toEqual(cards[0]);
    expect(resolvePersona(cards, 'reviewer')).toEqual(cards[1]);
    expect(resolvePersona(cards, 'nope')).toBeUndefined();
  });

  it('lists personas, marking the current and the next-new one', () => {
    const cards = [
      { id: 'persona-architect', name: 'Architect' },
      { id: 'persona-reviewer', name: 'Reviewer' },
    ];
    const text = formatPersonas(cards, 'persona-architect', 'persona-reviewer');
    expect(text).toContain('1. Architect (current)');
    expect(text).toContain('2. Reviewer (next /new)');
    expect(formatPersonas([], null, null)).toContain('Personas page');
  });

  it('shows a persona description in the list for other people', () => {
    const cards = [
      { id: 'persona-architect', name: 'Architect', description: 'Calm design reviews' },
      { id: 'persona-reviewer', name: 'Reviewer', description: '' },
    ];
    const text = formatPersonas(cards, 'persona-architect', null);
    expect(text).toContain('1. Architect — Calm design reviews (current)');
    expect(text).toContain('2. Reviewer\n');
  });

  it('lists the control commands in /help', () => {
    const text = helpText();
    for (const command of ['/sessionlist', '/workspace', '/permission', '/persona', '/personalist', '/force', '/mcp']) {
      expect(text).toContain(command);
    }
  });

  it('lists MCP servers with their sequence numbers and enabled state', () => {
    const text = formatMcpServers([
      { name: 'github', enabled: true },
      { name: 'filesystem', enabled: false },
    ]);
    expect(text.split('\n').slice(1)).toEqual(['1. github — enabled', '2. filesystem — disabled']);
    expect(formatMcpServers([])).toBe('No MCP servers configured.');
  });

  it('keeps one reply short', () => {
    expect(clip('x'.repeat(5000), 100).length).toBeLessThan(120);
  });

  it('shows the title and reason of a pending request', () => {
    const request: UiRequest = {
      id: 'r1',
      kind: 'permission',
      toolCallId: 't1',
      title: '运行 npm test',
      commandSummary: '会删除项目之外的文件',
    };
    const text = formatPending([request]);
    expect(text).toContain('运行 npm test');
    expect(text).toContain('会删除项目之外的文件');
    expect(text).toContain('1. Allow');
    expect(text).toContain('2. Always allow');
    expect(text).toContain('3. Deny');
    expect(text).toContain('option number');
    expect(text).not.toContain('/yes');
  });
});

describe('lastAssistantText', () => {
  const message = (role: string, content: AgentMessage['content']): AgentMessage => ({ role, content });

  it('reads the last assistant turn, from a string or from text blocks', () => {
    expect(lastAssistantText([message('user', 'hi'), message('assistant', 'done')])).toBe('done');
    expect(
      lastAssistantText([
        message('assistant', 'old'),
        message('assistant', [
          { type: 'reasoning', text: 'thinking' },
          { type: 'text', text: 'answer' },
        ]),
      ]),
    ).toBe('answer');
  });

  it('returns nothing when no assistant turn has text', () => {
    expect(lastAssistantText([message('user', 'hi')])).toBe('');
    expect(lastAssistantText([])).toBe('');
  });
});

const PERSONA_CARDS = [
  {
    id: 'persona-architect',
    name: 'Architect',
    description: '',
    identity: '',
    personality: '',
    background: '',
    requirements: '',
    replaceIdentity: false,
    cover: null,
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'persona-reviewer',
    name: 'Reviewer',
    description: '',
    identity: '',
    personality: '',
    background: '',
    requirements: '',
    replaceIdentity: false,
    cover: null,
    createdAt: 1,
    updatedAt: 1,
  },
];

describe('ChannelService', () => {
  let dir: string;
  let prompts: { id: string; text: string }[];
  let promptBehaviors: string[];
  let aborted: string[];
  let replies: string[];
  let modes: [string, string][];
  let personaUpdates: [string, string | null | undefined][];
  let created: Record<string, unknown>[];
  let mcpServers: { name: string; scope: 'user' | 'project'; enabled: boolean }[];
  let mcpToggles: { name: string; scope: 'user' | 'project'; enabled: boolean; project: string | null }[];
  let pending: UiRequest[];
  let responses: { id: string; requestId: string; response: UiResponse }[];
  let running: boolean;
  let simulateRunning: boolean;
  /** Just enough of the hub for the commands under test; each service gets its own sessions. */
  const hub = (archived: string[] = []) => {
    const records = new Map<string, Record<string, unknown>>([
      [
        'session-a',
        { id: 'session-a', title: 'A', status: 'idle', projectPath: '/work/a', mode: 'auto', personaId: null },
      ],
      [
        'session-b',
        { id: 'session-b', title: 'B', status: 'idle', projectPath: '/work/a', mode: 'default', personaId: null },
      ],
      [
        'session-c',
        { id: 'session-c', title: 'C', status: 'idle', projectPath: '/code/b', mode: 'plan', personaId: null },
      ],
    ]);
    for (const id of archived) records.get(id)!.archived = true;
    return {
      list: () => [...records.values()].map((record) => ({ ...record })),
      meta: (id: string) => ({ ...records.get(id) }),
      setMode: (id: string, mode: string) => {
        records.get(id)!.mode = mode;
        modes.push([id, mode]);
      },
      update: (id: string, patch: { personaId?: string | null }) => {
        Object.assign(records.get(id)!, patch);
        personaUpdates.push([id, patch.personaId]);
        return { ...records.get(id) };
      },
      isRunning: () => running,
      sessionState: () => ({ model: 'demo/model', stats: null, thinking: null, levels: [] }),
      open: async () => ({
        messages: [{ role: 'assistant', content: 'ok' }],
        pending: pending.map((item) => ({ ...item })),
      }),
      respond: (id: string, requestId: string, response: UiResponse) => {
        responses.push({ id, requestId, response });
        const index = pending.findIndex((item) => item.id === requestId);
        if (index >= 0) pending.splice(index, 1);
        if (simulateRunning) running = false;
      },
      abort: (id: string) => {
        aborted.push(id);
        if (simulateRunning) running = false;
      },
      prompt: async (id: string, payload: { text: string }, behavior?: string) => {
        prompts.push({ id, text: payload.text });
        promptBehaviors.push(behavior ?? '');
        if (simulateRunning) running = true;
      },
      listModels: async () => ({ models: [{ provider: 'demo', id: 'model' }], defaultModel: 'demo/model' }),
      create: async (options: Record<string, unknown>) => {
        created.push(options);
        const meta = {
          id: `new-${created.length}`,
          title: (options.title as string) || 'New',
          status: 'idle',
          projectPath: options.projectPath,
          mode: 'auto',
          personaId: options.personaId ?? null,
        };
        records.set(meta.id, meta);
        return meta;
      },
      projects: {
        workFolders: () => [{ path: '/work/a', name: 'Work A' }],
        projects: () => [{ path: '/code/b', name: 'Code B' }],
      },
      customize: {
        connectors: (_project: string | null) => mcpServers.map((item) => ({ ...item })),
        setConnectorEnabled: async (
          name: string,
          scope: 'user' | 'project',
          enabled: boolean,
          project: string | null,
        ) => {
          mcpToggles.push({ name, scope, enabled, project });
          const item = mcpServers.find((server) => server.name === name && server.scope === scope);
          if (item) item.enabled = enabled;
          return {};
        },
      },
      personas: {
        list: () => PERSONA_CARDS,
        get: (id: string) => PERSONA_CARDS.find((card) => card.id === id),
      },
      resourceChanged: () => undefined,
    } as never;
  };

  const service = (allow: string[], archived: string[] = []) => {
    const svc = new ChannelService(hub(archived), new Store(dir));
    // Replies normally leave through the bot; capture them instead.
    (svc as unknown as { reply: (chat: string, text: string) => Promise<void> }).reply = async (_c, text) => {
      replies.push(text);
    };
    svc['config'] = {
      weixin: { enabled: false, token: '', allow, workplace: null },
      qq: { enabled: false, token: '', allow, workplace: null },
      telegram: { enabled: false, token: '', allow, workplace: null },
    };
    return svc;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-'));
    prompts = [];
    promptBehaviors = [];
    aborted = [];
    replies = [];
    modes = [];
    personaUpdates = [];
    created = [];
    mcpServers = [
      { name: 'github', scope: 'user', enabled: true },
      { name: 'filesystem', scope: 'user', enabled: false },
    ];
    mcpToggles = [];
    pending = [];
    responses = [];
    running = false;
    simulateRunning = false;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('denies a chat that is not on the allow list, and says which id to add', async () => {
    await service(['999']).deliver({ chatId: '42', from: '@shark', text: 'hi' });
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('42');
    expect(prompts).toHaveLength(0);
  });

  it('prompts the bound session for plain text', async () => {
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: '修一下登录页' });
    expect(prompts).toEqual([{ id: 'session-a', text: '修一下登录页' }]);
    await expect.poll(() => replies.length).toBe(1);
    expect(replies[0]).toBe('ok');
  });

  it('creates a session for plain text when the chat has no bound session', async () => {
    const svc = service(['42']);
    await svc.deliver({ chatId: '42', text: '第一句话' });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ kind: 'work', projectPath: '/work/a' });
    expect(prompts).toEqual([{ id: 'new-1', text: '第一句话' }]);
    await expect.poll(() => replies.length).toBe(1);
    expect(replies[0]).toBe('ok');
  });

  it('creates a new session for plain text when the bound one is archived', async () => {
    const svc = service(['42'], ['session-a']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: '继续' });
    expect(created).toHaveLength(1);
    expect(prompts).toEqual([{ id: 'new-1', text: '继续' }]);
    // The new session is now bound, so the next message reuses it.
    await svc.deliver({ chatId: '42', text: '第二句' });
    expect(created).toHaveLength(1);
    expect(prompts.at(-1)).toEqual({ id: 'new-1', text: '第二句' });
  });

  it('shows full pending request details', async () => {
    pending.push({
      id: 'req-1',
      kind: 'permission',
      toolCallId: 'call-1',
      title: '运行 npm test',
      commandSummary: '这条命令会删除项目之外的文件',
    });
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: '/pending' });
    expect(replies.at(-1)).toContain('运行 npm test');
    expect(replies.at(-1)).toContain('这条命令会删除项目之外的文件');
    expect(replies.at(-1)).not.toContain('/yes');
  });

  it('approves a permission request with a plain yes while the turn is still running', async () => {
    simulateRunning = true;
    pending.push({
      id: 'req-1',
      kind: 'permission',
      toolCallId: 'call-1',
      title: 'Run npm test',
    });
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    const turn = svc.deliver({ chatId: '42', text: '跑一下测试' });
    await expect.poll(() => prompts.length).toBe(1);
    await svc.deliver({ chatId: '42', text: '同意' });
    expect(responses).toEqual([{ id: 'session-a', requestId: 'req-1', response: { value: 'Allow' } }]);
    await turn;
    expect(replies.at(-1)).toBe('ok');
  });

  it('rejects a permission request with no and confirms a confirm dialog', async () => {
    pending.push({ id: 'req-1', kind: 'permission', toolCallId: 'call-1', title: 'Run rm -rf build' });
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: 'no' });
    expect(responses.at(-1)).toEqual({ id: 'session-a', requestId: 'req-1', response: { value: 'Deny' } });
    pending.push({ id: 'req-2', kind: 'confirm', title: '重启服务？', message: '未保存的工作会丢失。' });
    await svc.deliver({ chatId: '42', text: '确认' });
    expect(responses.at(-1)).toEqual({ id: 'session-a', requestId: 'req-2', response: { confirmed: true } });
  });

  it('answers a multiple-choice question by option number and by free text', async () => {
    const request: UiRequest = {
      id: 'req-q',
      kind: 'questions',
      toolCallId: 'call-q',
      title: '重画范围？',
      questions: [
        {
          question: '要重画的范围是哪种？',
          header: '范围',
          multiSelect: false,
          options: [{ label: '主箭头光标' }, { label: '整套' }],
        },
      ],
    };
    pending.push(request);
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: '1' });
    expect(responses.at(-1)).toEqual({
      id: 'session-a',
      requestId: 'req-q',
      response: { answers: [{ selected: ['主箭头光标'] }] },
    });
    pending.push({ ...request, id: 'req-q2' });
    await svc.deliver({ chatId: '42', text: '都要，你看着办' });
    expect(responses.at(-1)?.response).toEqual({
      answers: [{ selected: [], other: '都要，你看着办' }],
    });
  });

  it('answers an option question while its turn is still running instead of queueing it', async () => {
    simulateRunning = true;
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    const turn = svc.deliver({ chatId: '42', text: '开始' });
    await expect.poll(() => prompts.length).toBe(1);
    pending.push({
      id: 'req-q',
      kind: 'questions',
      toolCallId: 'call-q',
      title: '继续吗？',
      questions: [
        { question: '继续吗？', header: '继续', multiSelect: false, options: [{ label: '继续' }, { label: '停' }] },
      ],
    });
    const answered = svc.deliver({ chatId: '42', text: '1' });
    await expect.poll(() => responses.length).toBe(1);
    expect(responses[0].response).toEqual({ answers: [{ selected: ['继续'] }] });
    expect(replies).not.toContain('Still thinking — this message is queued.');
    simulateRunning = false;
    running = false;
    await turn;
    await answered;
  });

  it('takes an option number for Always allow, and keeps a plain no as input text', async () => {
    pending.push({
      id: 'req-p',
      kind: 'permission',
      toolCallId: 'call-p',
      title: 'Run tests',
    });
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: '2' });
    expect(responses.at(-1)?.response).toEqual({ value: 'Always allow' });
    pending.push({
      id: 'req-i',
      kind: 'input',
      title: '为什么？',
      placeholder: '说明原因',
    });
    await svc.deliver({ chatId: '42', text: 'no' });
    expect(responses.at(-1)?.response).toEqual({ value: 'no' });
  });

  it('sends an answer from a turn woken by a background task back to the bound chat', async () => {
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    svc.observe({ type: 'status', sessionId: 'session-a', status: 'running' });
    svc.observe({
      type: 'pi',
      sessionId: 'session-a',
      event: { type: 'message_end', message: { role: 'assistant', content: '后台任务完成了' } },
    } as HostEvent);
    svc.observe({ type: 'status', sessionId: 'session-a', status: 'idle' });
    await expect.poll(() => replies).toContain('后台任务完成了');
  });

  it('pushes a pending request raised by a background turn to the bound chat', async () => {
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    svc.observe({ type: 'status', sessionId: 'session-a', status: 'running' });
    svc.observe({
      type: 'ui_request',
      sessionId: 'session-a',
      request: {
        id: 'req-bg',
        kind: 'permission',
        toolCallId: 'call-bg',
        title: '运行 npm test',
        commandSummary: '这条命令会修改项目文件',
      },
    });
    await expect.poll(() => replies.join('\n')).toContain('这条命令会修改项目文件');
  });

  it('sends files presented by the model to the bound WeChat chat', async () => {
    const svc = service(['wx1']);
    svc['bind']('wx1', 'session-a');
    svc['chatChannels'].wx1 = 'weixin';
    svc['lastInboundAt'].set('wx1', Date.now());
    const sent: { kind: string; chat: string; text?: string; file?: string }[] = [];
    svc['adapters'].set('weixin', {
      send: async (chat: string, text: string) => void sent.push({ kind: 'text', chat, text }),
      sendFile: async (chat: string, file: string) => void sent.push({ kind: 'file', chat, file }),
      stop: async () => undefined,
    });
    svc.observe({ type: 'status', sessionId: 'session-a', status: 'running' });
    svc.observe({
      type: 'session_outputs',
      sessionId: 'session-a',
      files: [{ path: '/work/a/App-1.0.AppImage', description: '安装包' }],
    });
    svc.observe({
      type: 'pi',
      sessionId: 'session-a',
      event: { type: 'message_end', message: { role: 'assistant', content: '安装包已生成' } },
    } as HostEvent);
    svc.observe({ type: 'status', sessionId: 'session-a', status: 'idle' });
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ kind: 'file', chat: 'wx1', file: '/work/a/App-1.0.AppImage' });
    expect(replies).toContain('安装包已生成');
  });

  it('stops the bound session', async () => {
    await service(['42']).deliver({ chatId: '42', text: '/stop' });
    expect(aborted).toEqual(['session-a']);
  });

  it('answers a queued message as soon as it has to wait behind a running turn', async () => {
    simulateRunning = true;
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    const first = svc.deliver({ chatId: '42', text: '第一句' });
    await expect.poll(() => prompts.length).toBe(1);
    const second = svc.deliver({ chatId: '42', text: '第二句' });
    await expect.poll(() => replies).toContain('Still thinking — this message is queued.');
    expect(prompts.map((item) => item.text)).toEqual(['第一句']);
    simulateRunning = false;
    running = false;
    await first;
    await second;
    expect(prompts.map((item) => item.text)).toEqual(['第一句', '第二句']);
  });

  it('requires a message after /force without stopping the current task', async () => {
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: '/force' });
    expect(replies.at(-1)).toBe('Send the message to prioritize after /force.');
    expect(aborted).toEqual([]);
  });

  it('sends /force with a message as a steer after the current step, before queued messages', async () => {
    simulateRunning = true;
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    const first = svc.deliver({ chatId: '42', text: '第一句' });
    await expect.poll(() => prompts.length).toBe(1);
    const second = svc.deliver({ chatId: '42', text: '普通排队' });
    await expect.poll(() => replies).toContain('Still thinking — this message is queued.');
    const forced = svc.deliver({ chatId: '42', text: '/force 插队消息' });
    await expect.poll(() => prompts.length).toBe(2);
    expect(prompts.map((item) => item.text)).toEqual(['第一句', '插队消息']);
    expect(promptBehaviors).toEqual(['followUp', 'steer']);
    expect(aborted).toEqual([]);
    await forced;
    simulateRunning = false;
    running = false;
    await second;
    await first;
    expect(prompts.map((item) => item.text)).toEqual(['第一句', '插队消息', '普通排队']);
    expect(promptBehaviors).toEqual(['followUp', 'steer', 'followUp']);
  });

  it('switches the binding with /use and answers /sessions', async () => {
    const svc = service(['42']);
    await svc.deliver({ chatId: '42', text: '/use session-b' });
    expect(replies.at(-1)).toContain('B');
    await svc.deliver({ chatId: '42', text: '/sessions' });
    expect(replies.at(-1)).toContain('→ session-b');
  });

  it('binds by the number shown in the scoped list, and --all crosses workplaces', async () => {
    const svc = service(['42']);
    await svc.deliver({ chatId: '42', text: '/workspace /work/a' });
    await svc.deliver({ chatId: '42', text: '/session 2' });
    expect(replies.at(-1)).toContain('B');
    await svc.deliver({ chatId: '42', text: '/sessionlist' });
    expect(replies.at(-1)).toContain('/work/a');
    expect(replies.at(-1)).toContain('→ session-b');
    await svc.deliver({ chatId: '42', text: '/sessionlist --all' });
    expect(replies.at(-1)).toContain('session-c');
    // The number resolves against the list just shown, even though the chat is scoped elsewhere.
    await svc.deliver({ chatId: '42', text: '/session 3' });
    expect(replies.at(-1)).toContain('C');
  });

  it('lists workplaces and creates the next session in the chosen one', async () => {
    const svc = service(['42']);
    await svc.deliver({ chatId: '42', text: '/workplacelist' });
    expect(replies.at(-1)).toContain('/work/a');
    expect(replies.at(-1)).toContain('/code/b');
    await svc.deliver({ chatId: '42', text: '/workspace 2' });
    expect(replies.at(-1)).toContain('/code/b');
    await svc.deliver({ chatId: '42', text: '/new 干活' });
    expect(created.at(-1)).toMatchObject({
      kind: 'code',
      projectPath: '/code/b',
      worktree: true,
      title: '干活',
    });
  });

  it('switches the permission mode of the bound session', async () => {
    const svc = service(['42']);
    await svc.deliver({ chatId: '42', text: '/permission 4' });
    expect(modes).toEqual([['session-a', 'plan']]);
    expect(replies.at(-1)).toContain('Plan');
    await svc.deliver({ chatId: '42', text: '/permissionlist' });
    expect(replies.at(-1)).toContain('4. Plan');
  });

  it('sets a persona on the bound session and as the next /new default', async () => {
    const svc = service(['42']);
    await svc.deliver({ chatId: '42', text: '/personalist' });
    expect(replies.at(-1)).toContain('Architect');
    await svc.deliver({ chatId: '42', text: '/persona 2' });
    expect(personaUpdates).toEqual([['session-a', 'persona-reviewer']]);
    await svc.deliver({ chatId: '42', text: '/persona' });
    expect(replies.at(-1)).toContain('Reviewer');
    await svc.deliver({ chatId: '42', text: '/new' });
    expect(created.at(-1)).toMatchObject({ personaId: 'persona-reviewer' });
    await svc.deliver({ chatId: '42', text: '/persona none' });
    expect(personaUpdates.at(-1)).toEqual(['new-1', null]);
  });

  it('lists MCP servers and toggles the one matching the shown number', async () => {
    const svc = service(['42']);
    svc['bind']('42', 'session-a');
    await svc.deliver({ chatId: '42', text: '/mcp' });
    expect(replies.at(-1)).toBe('MCP servers (toggle: /mcp <number>):\n1. github — enabled\n2. filesystem — disabled');
    await svc.deliver({ chatId: '42', text: '/mcp 2' });
    expect(replies.at(-1)).toBe('Enabled MCP server filesystem.');
    expect(mcpToggles).toEqual([{ name: 'filesystem', scope: 'user', enabled: true, project: '/work/a' }]);
    await svc.deliver({ chatId: '42', text: '/mcp' });
    expect(replies.at(-1)).toContain('2. filesystem — enabled');
    await svc.deliver({ chatId: '42', text: '/mcp 1' });
    expect(mcpToggles.at(-1)).toEqual({ name: 'github', scope: 'user', enabled: false, project: '/work/a' });
    await svc.deliver({ chatId: '42', text: '/mcp 99' });
    expect(replies.at(-1)).toContain('No MCP server matches "99"');
  });

  it('remembers the workplace and persona for the next service start', async () => {
    const first = service(['42']);
    await first.deliver({ chatId: '42', text: '/workspace 2' });
    await first.deliver({ chatId: '42', text: '/persona 1' });
    const second = service(['42']);
    await second.deliver({ chatId: '42', text: '/new' });
    expect(created.at(-1)).toMatchObject({
      kind: 'code',
      projectPath: '/code/b',
      personaId: 'persona-architect',
    });
  });

  it("starts new sessions in the channel's default workplace", async () => {
    const svc = service(['42']);
    svc['config'].qq = { ...svc['config'].qq, workplace: '/code/b' };
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/new 干活' });
    expect(created.at(-1)).toMatchObject({ kind: 'code', projectPath: '/code/b', worktree: true });
    // The session list follows the same default without a `/workspace` in this chat.
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/sessionlist' });
    expect(replies.at(-1)).toContain('/code/b');
  });

  it('lets a chat /workspace override the channel default', async () => {
    const svc = service(['42']);
    svc['config'].qq = { ...svc['config'].qq, workplace: '/code/b' };
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/workspace /work/a' });
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/new' });
    expect(created.at(-1)).toMatchObject({ kind: 'work', projectPath: '/work/a' });
  });

  it('saving a channel default replaces the choices its chats made with /workspace', async () => {
    const svc = service(['42', 'wx1']);
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/workspace /work/a' });
    // A chat on another channel keeps its own choice.
    await svc.deliver({ channel: 'weixin', chatId: 'wx1', text: '/workspace /work/a' });
    await svc.save({
      ...svc['config'],
      qq: { ...svc['config'].qq, workplace: '/code/b' },
    });
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/new' });
    expect(created.at(-1)).toMatchObject({ kind: 'code', projectPath: '/code/b' });
    await svc.deliver({ channel: 'weixin', chatId: 'wx1', text: '/new' });
    expect(created.at(-1)).toMatchObject({ kind: 'work', projectPath: '/work/a' });
  });

  it('routes a QQ reply back through QQ, quoting the message that asked', async () => {
    // No reply override here: the point is that the message leaves through the channel adapter.
    const svc = new ChannelService(hub(), new Store(dir));
    svc['config'] = {
      telegram: { enabled: false, token: '', allow: [], workplace: null },
      qq: { enabled: true, token: '', allow: ['group:g1'], workplace: null },
      weixin: { enabled: false, token: '', allow: [], workplace: null },
    };
    const sent: { chat: string; text: string; replyTo?: string }[] = [];
    (svc as unknown as { adapters: Map<string, unknown> }).adapters.set('qq', {
      send: async (chat: string, text: string, replyTo?: string) => void sent.push({ chat, text, replyTo }),
      stop: async () => undefined,
    });
    await svc.deliver({ channel: 'qq', chatId: 'group:g1', msgId: 'm9', text: '/help' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ chat: 'group:g1', replyTo: 'm9' });
    expect(sent[0].text).toContain('/sessionlist');
  });

  it('refuses to enable a channel without a token', async () => {
    const svc = service(['42']);
    await expect(
      svc.save({
        telegram: { enabled: true, token: '   ', allow: [], workplace: null },
        qq: { enabled: false, token: '', allow: [], workplace: null },
        weixin: { enabled: false, token: '', allow: [], workplace: null },
      }),
    ).rejects.toThrow(/token/i);
  });
});

describe('QQ channel', () => {
  it('reads AppID:Secret from one settings field', () => {
    expect(parseQQCredentials('102123456:AbCdEf123456')).toEqual({
      appId: '102123456',
      secret: 'AbCdEf123456',
    });
    expect(parseQQCredentials('102123456')).toBeUndefined();
    expect(parseQQCredentials('abc:def')).toBeUndefined();
    expect(parseQQCredentials(' 102123456:AbCdEf123456 ')).toBeDefined();
  });

  it('turns a C2C message into a chat, dropping the bot mention', () => {
    expect(
      messageFromDispatch({
        op: 0,
        t: 'C2C_MESSAGE_CREATE',
        d: { id: 'm1', content: '<@!123> /status', author: { user_openid: 'u1' } },
      }),
    ).toEqual({ chatId: 'c2c:u1', openid: 'u1', msgId: 'm1', text: '/status', from: 'u1' });
  });

  it('keeps a group @ keyed by the group, not the speaker', () => {
    const message = messageFromDispatch({
      op: 0,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: { id: 'm2', content: '<@!123> 修一下', group_openid: 'g1', author: { member_openid: 'u2' } },
    });
    expect(message).toMatchObject({ chatId: 'group:g1', groupOpenId: 'g1', text: '修一下' });
  });

  it('ignores other events and empty messages', () => {
    expect(messageFromDispatch({ op: 0, t: 'READY', d: {} })).toBeUndefined();
    expect(
      messageFromDispatch({
        op: 0,
        t: 'C2C_MESSAGE_CREATE',
        d: { id: 'm3', content: '  ', author: { user_openid: 'u1' } },
      }),
    ).toBeUndefined();
  });

  it('splits a long answer into QQ-sized pieces', () => {
    const parts = splitContent(['a'.repeat(50), 'b'.repeat(50), 'c'.repeat(50)].join('\n'), 60);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 60)).toBe(true);
  });
});

describe('WeChat ClawBot', () => {
  it('reads the scan state, taking the token only when confirmed', () => {
    expect(readStatus({ status: 'wait' })).toEqual({ status: 'wait' });
    expect(readStatus({ status: 'scaned' })).toEqual({ status: 'scaned' });
    expect(readStatus({ status: 'confirmed', bot_token: 'tok-1', ilink_bot_id: 'bot' })).toEqual({
      status: 'confirmed',
      token: 'tok-1',
    });
    expect(readStatus(null)).toEqual({ status: 'wait' });
  });

  it('joins the text items of an inbound message and keeps its context token', () => {
    expect(
      readMessage({
        from_user_id: 'wxid_u1',
        context_token: 'ctx-9',
        item_list: [
          { type: 1, text_item: { text: '修一下' } },
          { type: 1, text_item: { text: ' 登录页' } },
        ],
      }),
    ).toEqual({ chatId: 'wxid_u1', text: '修一下 登录页', contextToken: 'ctx-9', from: 'wxid_u1' });
  });

  it('ignores non-text and anonymous updates', () => {
    expect(readMessage({ from_user_id: 'wxid_u1', item_list: [{ type: 2, image_item: {} }] })).toBeUndefined();
    expect(readMessage({ context_token: 'ctx', item_list: [{ type: 1, text_item: { text: 'hi' } }] })).toBeUndefined();
    expect(readMessage('nope')).toBeUndefined();
  });

  it('splits a long answer into WeChat-sized pieces', () => {
    const parts = splitText(Array.from({ length: 40 }, () => 'x'.repeat(40)).join('\n'), 200);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 200)).toBe(true);
  });

  it('uploads a file to the CDN and sends it as a file message', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-file-'));
    const filePath = path.join(dir, 'App-1.0.AppImage');
    const content = Buffer.from('installer bytes');
    fs.writeFileSync(filePath, content);
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      if (url.includes('ilink/bot/getuploadurl'))
        return new Response(JSON.stringify({ upload_param: 'up-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      if (url.startsWith('https://novac2c.cdn.weixin.qq.com/c2c/upload'))
        return new Response(null, { status: 200, headers: { 'x-encrypted-param': 'dl-1' } });
      if (url.includes('ilink/bot/sendmessage'))
        return new Response(JSON.stringify({ ret: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const channel = new WeixinChannel('tok', () => undefined);
      await channel.sendFile('wx1', filePath, 'ctx-1');
      expect(calls).toHaveLength(3);
      const uploadBody = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
      const padded = Math.ceil((content.byteLength + 1) / 16) * 16;
      expect(calls[0].url).toContain('ilink/bot/getuploadurl');
      expect(uploadBody).toMatchObject({
        media_type: 3,
        to_user_id: 'wx1',
        rawsize: content.byteLength,
        rawfilemd5: createHash('md5').update(content).digest('hex'),
        filesize: padded,
        no_need_thumb: true,
      });
      expect(uploadBody.aeskey).toMatch(/^[0-9a-f]{32}$/);
      expect(calls[1].url).toContain('encrypted_query_param=up-1');
      expect(calls[1].url).toContain(`filekey=${String(uploadBody.filekey)}`);
      const encrypted = calls[1].init.body as Buffer;
      expect(encrypted.byteLength).toBe(padded);
      const decipher = createDecipheriv('aes-128-ecb', Buffer.from(String(uploadBody.aeskey), 'hex'), null);
      expect(Buffer.concat([decipher.update(encrypted), decipher.final()]).equals(content)).toBe(true);
      const sentBody = JSON.parse(String(calls[2].init.body)) as {
        msg: { context_token: string; item_list: { type: number; file_item: Record<string, unknown> }[] };
      };
      expect(sentBody.msg.context_token).toBe('ctx-1');
      const item = sentBody.msg.item_list[0];
      expect(item.type).toBe(4);
      expect(item.file_item).toMatchObject({
        file_name: 'App-1.0.AppImage',
        len: String(content.byteLength),
        media: {
          encrypt_query_param: 'dl-1',
          aes_key: Buffer.from(String(uploadBody.aeskey)).toString('base64'),
          encrypt_type: 1,
        },
      });
    } finally {
      vi.unstubAllGlobals();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('WeChat reply window', () => {
  const stub = (dir: string) =>
    new ChannelService(
      {
        list: () => [],
        meta: (id: string) => ({ id, title: id }),
        isRunning: () => false,
        sessionState: () => null,
        open: async () => ({ messages: [], pending: [] }),
        respond: () => undefined,
        abort: () => undefined,
        prompt: async () => undefined,
        projects: { workFolders: () => [] },
        resourceChanged: () => undefined,
      } as never,
      new Store(dir),
    );

  it('drops a reply more than 24 hours after the user spoke', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-window-'));
    const svc = stub(dir);
    svc['config'] = {
      telegram: { enabled: false, token: '', allow: [], workplace: null },
      qq: { enabled: false, token: '', allow: [], workplace: null },
      weixin: { enabled: true, token: 'tok', allow: ['wx1'], workplace: null },
    };
    const sent: string[] = [];
    (svc as unknown as { adapters: Map<string, unknown> }).adapters.set('weixin', {
      send: async (_chat: string, text: string) => void sent.push(text),
      stop: async () => undefined,
    });
    const at = (svc as unknown as { lastInboundAt: Map<string, number> }).lastInboundAt;
    const reply = (svc as unknown as { reply: (chat: string, text: string) => Promise<void> }).reply.bind(svc);

    at.set('wx1', Date.now() - 25 * 3600_000);
    await reply('wx1', 'late');
    expect(sent).toHaveLength(0);

    at.set('wx1', Date.now() - 1000);
    await reply('wx1', 'in time');
    expect(sent).toEqual(['in time']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
