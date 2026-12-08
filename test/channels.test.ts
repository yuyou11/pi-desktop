// IM control: what a chat message means, who may send it, and what the bridge does with it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChannelService, lastAssistantText } from '../src/agent/channels/service';
import { chunk } from '../src/agent/channels/telegram';
import { messageFromDispatch, parseQQCredentials, splitContent } from '../src/agent/channels/qq';
import { readMessage, readStatus, splitText } from '../src/agent/channels/weixin';
import {
  clip,
  formatPermissions,
  formatPersonas,
  formatSessions,
  formatWorkplaces,
  helpText,
  parseCommand,
  parseSessionList,
  resolvePermissionMode,
  resolvePersona,
} from '../src/agent/channels/commands';
import { Store } from '../src/agent/store';
import { chatAllowed } from '../src/shared/channels';
import type { AgentMessage } from '../src/shared/protocol';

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
  });

  it('reads the session list flags and rejects a bad limit', () => {
    expect(parseCommand('/sessionlist --all')).toEqual({ kind: 'sessions', all: true, limit: null });
    expect(parseCommand('/sessions --limit 3')).toEqual({ kind: 'sessions', all: false, limit: 3 });
    expect(parseCommand('/sessionlist --limit=5 --all')).toEqual({ kind: 'sessions', all: true, limit: 5 });
    expect(parseCommand('/sessionlist --limit 0')).toEqual({ kind: 'usage', name: 'sessionlist' });
    expect(parseCommand('/sessionlist --limit x')).toEqual({ kind: 'usage', name: 'sessionlist' });
  });

  it('parses workplace, permission and persona commands with their aliases', () => {
    expect(parseCommand('/session abc')).toEqual({ kind: 'bind', session: 'abc' });
    expect(parseCommand('/session')).toEqual({ kind: 'bind' });
    expect(parseCommand('/workplace')).toEqual({ kind: 'workplace' });
    expect(parseCommand('/workplace 2')).toEqual({ kind: 'workplace', target: '2' });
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
    expect(resolvePermissionMode('acceptEdits')).toBe('acceptEdits');
    expect(resolvePermissionMode('Accept edits')).toBe('acceptEdits');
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

  it('lists the control commands in /help', () => {
    const text = helpText();
    for (const command of ['/sessionlist', '/workplace', '/permission', '/persona', '/personalist']) {
      expect(text).toContain(command);
    }
  });

  it('keeps one reply short', () => {
    expect(clip('x'.repeat(5000), 100).length).toBeLessThan(120);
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
  let aborted: string[];
  let replies: string[];
  let modes: [string, string][];
  let personaUpdates: [string, string | null | undefined][];
  let created: Record<string, unknown>[];
  /** Just enough of the hub for the commands under test; each service gets its own sessions. */
  const hub = () => {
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
      isRunning: () => false,
      sessionState: () => ({ model: 'demo/model', stats: null, thinking: null, levels: [] }),
      open: async () => ({ messages: [{ role: 'assistant', content: 'ok' }], pending: [] }),
      respond: () => undefined,
      abort: (id: string) => void aborted.push(id),
      prompt: async (id: string, payload: { text: string }) => void prompts.push({ id, text: payload.text }),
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
      personas: {
        list: () => PERSONA_CARDS,
        get: (id: string) => PERSONA_CARDS.find((card) => card.id === id),
      },
      resourceChanged: () => undefined,
    } as never;
  };

  const service = (allow: string[]) => {
    const svc = new ChannelService(hub(), new Store(dir));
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
    aborted = [];
    replies = [];
    modes = [];
    personaUpdates = [];
    created = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('denies a chat that is not on the allow list, and says which id to add', async () => {
    await service(['999']).deliver({ chatId: '42', from: '@shark', text: 'hi' });
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('42');
    expect(prompts).toHaveLength(0);
  });

  it('prompts the bound session for plain text', async () => {
    await service(['42']).deliver({ chatId: '42', text: '修一下登录页' });
    expect(prompts).toEqual([{ id: 'session-a', text: '修一下登录页' }]);
    await expect.poll(() => replies.length).toBe(1);
    expect(replies[0]).toBe('ok');
  });

  it('stops the bound session', async () => {
    await service(['42']).deliver({ chatId: '42', text: '/stop' });
    expect(aborted).toEqual(['session-a']);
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
    await svc.deliver({ chatId: '42', text: '/workplace /work/a' });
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
    await svc.deliver({ chatId: '42', text: '/workplace 2' });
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

  it('remembers the workplace and persona for the next service start', async () => {
    const first = service(['42']);
    await first.deliver({ chatId: '42', text: '/workplace 2' });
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
    // The session list follows the same default without a `/workplace` in this chat.
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/sessionlist' });
    expect(replies.at(-1)).toContain('/code/b');
  });

  it('lets a chat /workplace override the channel default', async () => {
    const svc = service(['42']);
    svc['config'].qq = { ...svc['config'].qq, workplace: '/code/b' };
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/workplace /work/a' });
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/new' });
    expect(created.at(-1)).toMatchObject({ kind: 'work', projectPath: '/work/a' });
  });

  it('saving a channel default replaces the choices its chats made with /workplace', async () => {
    const svc = service(['42', 'wx1']);
    await svc.deliver({ channel: 'qq', chatId: '42', text: '/workplace /work/a' });
    // A chat on another channel keeps its own choice.
    await svc.deliver({ channel: 'weixin', chatId: 'wx1', text: '/workplace /work/a' });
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
