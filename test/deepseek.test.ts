// Converting a DeepSeek chat-history export into pi sessions: the active branch, uploads,
// thinking and search steps, and the files the importer writes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { decodeUserContent } from '@shared/attachments';
import type { AgentMessage, SessionMeta } from '@shared/protocol';
import { describe, expect, it } from 'vitest';
import { emptySession, replay } from '../src/renderer/src/store/transcript';
import { setActiveLocale } from '../src/shared/i18n/runtime';

// The importer writes its own lines (search steps, an empty reply) in the host's language.
setActiveLocale('en');
import {
  activeBranch,
  importDeepSeekChats,
  scanDeepSeekExport,
  toMessages,
  type ChatFiles,
} from '../src/agent/deepseek';
import { makeZip } from './zip-builder';

// An 8×8 PNG: enough for the sniffing and resizing the importer runs.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4EWCDFTEMLQkAWbdVAWo82ZEAAAAASUVORK5CYII=',
  'base64',
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-deepseek-'));

/** In-memory uploads for the converter; saved files are recorded instead of written. */
function source(files: Record<string, Buffer> = {}) {
  const saved: { name: string; bytes: Buffer }[] = [];
  const chatFiles: ChatFiles = {
    read: (exportPath) => files[exportPath] ?? null,
    save: (name, bytes) => {
      saved.push({ name, bytes });
      return path.join(tmp, 'saved', name);
    },
  };
  return { chatFiles, saved };
}

const chat = (over: Record<string, unknown> = {}) => ({
  id: 'chat-1',
  title: '定积分换元法证明',
  pinned: false,
  inserted_at: '2026-12-07T02:30:31.391Z',
  updated_at: '2026-12-07T02:30:52.378Z',
  messages: [] as unknown[],
  ...over,
});

const user = (id: number, text: string, fragments: unknown[] = [], parent: number | null = null) => ({
  id,
  parent_id: parent,
  role: 'USER',
  inserted_at: '2026-12-07T02:30:39.648Z',
  fragments: [{ type: 'REQUEST', content: text }, ...fragments],
});

const assistant = (id: number, fragments: unknown[], parent: number | null = null) => ({
  id,
  parent_id: parent,
  role: 'ASSISTANT',
  inserted_at: '2026-12-07T02:30:39.642Z',
  fragments,
});

const imageFile = (exportPath: string, name = 'shot.png') => ({
  type: 'FILE',
  files: [{ id: `f-${name}`, file_name: name, file_size: PNG.length, is_image: true, export_path: exportPath }],
});

describe('active branch', () => {
  it('follows current_message_id back to the root, not every regenerated answer', () => {
    const messages = [
      user(1, 'first'),
      assistant(2, [{ type: 'RESPONSE', content: 'old answer' }], 1),
      assistant(3, [{ type: 'RESPONSE', content: 'regenerated answer' }], 1),
      user(4, 'second', [], 3),
    ];
    const branch = activeBranch(chat({ messages, current_message_id: 4 }) as never);
    expect(branch.map((m) => m.id)).toEqual([1, 3, 4]);
  });

  it('falls back to the last message when the pointer is missing', () => {
    const messages = [user(1, 'first'), assistant(2, [{ type: 'RESPONSE', content: 'answer' }], 1)];
    expect(activeBranch(chat({ messages }) as never).map((m) => m.id)).toEqual([1, 2]);
  });
});

describe('converting a conversation', () => {
  it('keeps thinking, search steps and the answer in one assistant message', async () => {
    const messages = await toMessages(
      chat({
        current_message_id: 2,
        messages: [
          user(1, '钢塔是干什么的'),
          assistant(
            2,
            [
              { type: 'THINK', content: '先搜一下这座塔。' },
              { type: 'TOOL_SEARCH', queries: ['西电 钢塔', '逐日工程'] },
              { type: 'TOOL_OPEN', title: '話你知/逐日工程', url: 'https://example.com/a' },
              { type: 'RESPONSE', content: '那是空间太阳能电站的支撑塔。' },
              { type: 'CONTENT_RISK', content: 'AI-generated', style: 'WARNING' },
            ],
            1,
          ),
        ],
      }) as never,
      source().chatFiles,
    );
    expect(messages).toHaveLength(2);
    const reply = messages[1] as { role: string; content: { type: string; thinking?: string; text?: string }[] };
    expect(reply.role).toBe('assistant');
    expect(reply.content[0]).toMatchObject({ type: 'thinking', thinking: '先搜一下这座塔。' });
    const text = reply.content[1].text ?? '';
    expect(text).toContain('西电 钢塔');
    expect(text).toContain('逐日工程');
    expect(text).toContain('那是空间太阳能电站的支撑塔。');
    // The disclaimer fragment is not worth a line of its own.
    expect(text).not.toContain('AI-generated');
  });

  it('encodes an uploaded image as a native attachment', async () => {
    const { chatFiles } = source({ 'chat_sessions/chat-1_files/a.png': PNG });
    const messages = await toMessages(
      chat({
        current_message_id: 1,
        messages: [user(1, '这张图讲的什么', [imageFile('chat_sessions/chat-1_files/a.png')])],
      }) as never,
      chatFiles,
    );
    const message = messages[0] as { content: { type: string; text?: string }[] };
    expect(Array.isArray(message.content)).toBe(true);
    expect(message.content[0].type).toBe('text');
    expect(message.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const decoded = decodeUserContent(message.content as never);
    expect(decoded.text).toBe('这张图讲的什么');
    expect(decoded.attachments).toHaveLength(1);
    expect(decoded.attachments[0]).toMatchObject({ kind: 'image', name: 'shot.png' });
  });

  it('saves a non-image upload and refers to it by path', async () => {
    const { chatFiles, saved } = source({ 'chat_sessions/chat-1_files/a.pdf': Buffer.from('%PDF-1.4') });
    const messages = await toMessages(
      chat({
        current_message_id: 1,
        messages: [
          user(1, '', [
            {
              type: 'FILE',
              files: [
                {
                  id: 'f1',
                  file_name: '作业.pdf',
                  file_size: 8,
                  is_image: false,
                  export_path: 'chat_sessions/chat-1_files/a.pdf',
                },
              ],
            },
          ]),
        ],
      }) as never,
      chatFiles,
    );
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe('f1-作业.pdf');
    const decoded = decodeUserContent((messages[0] as unknown as { content: never }).content);
    expect(decoded.attachments[0]).toMatchObject({ kind: 'file', mimeType: 'application/pdf' });
  });

  it('leaves out what the archive does not carry, and keeps the text', async () => {
    const messages = await toMessages(
      chat({
        current_message_id: 1,
        messages: [user(1, '图没导出来', [imageFile('chat_sessions/chat-1_files/missing.png')])],
      }) as never,
      source().chatFiles,
    );
    expect((messages[0] as { content: string }).content).toBe('图没导出来');
  });

  it('gives an assistant message with no fragments a readable line', async () => {
    const messages = await toMessages(
      chat({ current_message_id: 2, messages: [user(1, 'hi'), assistant(2, [], 1)] }) as never,
      source().chatFiles,
    );
    const text = (messages[1] as { content: { text?: string }[] }).content[0].text ?? '';
    expect(text.trim()).not.toBe('');
  });

  it('drops an empty user message instead of writing an unusable turn', async () => {
    const messages = await toMessages(
      chat({ current_message_id: 1, messages: [user(1, '   ')] }) as never,
      source().chatFiles,
    );
    expect(messages).toHaveLength(0);
  });
});

describe('reading an imported conversation', () => {
  const meta = { id: 's1', kind: 'chat', title: 't', projectPath: '/c', cwd: '/c' } as SessionMeta;
  const items = (messages: unknown[], view: 'normal' | 'thinking' = 'normal') => {
    const view2 = emptySession(meta);
    replay(view2, messages as AgentMessage[], view);
    return view2.items;
  };

  it('shows the answer with its attachment and keeps thinking out of the plain view', async () => {
    const { chatFiles } = source({ 'chat_sessions/chat-1_files/a.png': PNG });
    const messages = await toMessages(
      chat({
        current_message_id: 2,
        messages: [
          user(1, '这张图讲的什么', [imageFile('chat_sessions/chat-1_files/a.png')]),
          assistant(
            2,
            [
              { type: 'THINK', content: '这是推导图。' },
              { type: 'TOOL_SEARCH', queries: ['定积分'] },
              { type: 'RESPONSE', content: '这是换元法的推导。' },
            ],
            1,
          ),
        ],
      }) as never,
      chatFiles,
    );
    const normal = JSON.stringify(items(messages));
    expect(normal).toContain('换元法');
    expect(normal).toContain('定积分');
    // The attachment survives the round trip into a transcript item.
    expect(normal).toContain('shot.png');
  });

  it('shows the reasoning once thinking is on', async () => {
    const messages = await toMessages(
      chat({
        current_message_id: 2,
        messages: [
          user(1, '问'),
          assistant(
            2,
            [
              { type: 'THINK', content: '这是推导图。' },
              { type: 'RESPONSE', content: '答' },
            ],
            1,
          ),
        ],
      }) as never,
      source().chatFiles,
    );
    expect(JSON.stringify(items(messages, 'thinking'))).toContain('这是推导图');
  });
});

describe('scanning and importing an export', () => {
  const chatJson = (over: Record<string, unknown> = {}) =>
    JSON.stringify(
      chat({
        current_message_id: 2,
        messages: [user(1, '你好'), assistant(2, [{ type: 'RESPONSE', content: '你好呀' }])],
        ...over,
      }),
    );
  const zip = (chats: { id: string; title: string }[], over: Record<string, unknown>[] = []) =>
    makeZip([
      { name: 'manifest.json', data: JSON.stringify({ export_format_version: 3 }) },
      { name: 'user.json', data: JSON.stringify({ user_id: 'u1', email: '354*****95@qq.com' }) },
      ...chats.map((c, i) => ({
        name: `chat_sessions/${c.id}.json`,
        data: chatJson({ id: c.id, title: c.title, ...over[i] }),
        deflate: true,
      })),
    ]);

  it('summarizes the archive and marks what is already in the sidebar', () => {
    const file = path.join(tmp, 'scan.zip');
    fs.writeFileSync(
      file,
      zip([
        { id: 'a', title: '定积分换元法证明' },
        { id: 'b', title: 'Steam 激活' },
      ]),
    );
    const summary = scanDeepSeekExport(file, new Set(['b']));
    expect(summary.formatVersion).toBe(3);
    expect(summary.account).toBe('354*****95@qq.com');
    expect(summary.chats.map((c) => c.title).sort()).toEqual(['Steam 激活', '定积分换元法证明'].sort());
    expect(summary.chats.find((c) => c.id === 'b')?.imported).toBe(true);
    expect(summary.chats.find((c) => c.id === 'a')?.messages).toBe(2);
  });

  it('refuses a format version it does not understand', () => {
    const file = path.join(tmp, 'v9.zip');
    fs.writeFileSync(file, makeZip([{ name: 'manifest.json', data: JSON.stringify({ export_format_version: 9 }) }]));
    expect(() => scanDeepSeekExport(file)).toThrow(/version 9/);
  });

  it('writes sessions that pi can open again', async () => {
    const file = path.join(tmp, 'import.zip');
    fs.writeFileSync(
      file,
      makeZip([
        { name: 'manifest.json', data: JSON.stringify({ export_format_version: 3 }) },
        {
          name: 'chat_sessions/a.json',
          data: chatJson({
            id: 'a',
            title: '定积分换元法证明',
            messages: [user(1, '你好'), assistant(2, [{ type: 'RESPONSE', content: '你好呀' }])],
          }),
          deflate: true,
        },
      ]),
    );
    const rootDir = path.join(tmp, 'chats');
    const progress: number[] = [];
    const imported = await importDeepSeekChats({
      zip: file,
      ids: ['a'],
      rootDir,
      onProgress: (done) => progress.push(done),
    });
    expect(imported).toHaveLength(1);
    expect(progress).toEqual([1]);
    const [session] = imported;
    expect(session.title).toBe('定积分换元法证明');
    expect(session.cwd.startsWith(rootDir)).toBe(true);
    expect(fs.existsSync(session.sessionFile)).toBe(true);

    const manager = SessionManager.open(session.sessionFile, undefined, session.cwd);
    expect(manager.getSessionName()).toBe('定积分换元法证明');
    const texts = manager
      .buildSessionProjection()
      .messages.map((m) =>
        'content' in m ? (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)) : '',
      );
    expect(texts.join('\n')).toContain('你好呀');
  });

  it('only writes the conversations that were chosen', async () => {
    const file = path.join(tmp, 'chosen.zip');
    fs.writeFileSync(
      file,
      zip([
        { id: 'a', title: 'keep' },
        { id: 'b', title: 'skip' },
      ]),
    );
    const imported = await importDeepSeekChats({ zip: file, ids: ['b'], rootDir: path.join(tmp, 'chats-b') });
    expect(imported.map((c) => c.title)).toEqual(['skip']);
  });
});
