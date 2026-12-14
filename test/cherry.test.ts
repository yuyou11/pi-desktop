// Converting a Cherry Studio v2 backup (SQLite) into pi sessions: active branches,
// thinking, tool calls/results, attachments, summaries and the direct database path.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { decodeUserContent } from '@shared/attachments';
import { describe, expect, it } from 'vitest';
import { setActiveLocale } from '../src/shared/i18n/runtime';
import { importCherryChats, scanCherryExport } from '../src/agent/cherry';
import { SessionHub } from '../src/agent/hub';
import { makeZip } from './zip-builder';

setActiveLocale('en');

// An 8×8 PNG: enough for the sniffing and resizing the importer runs.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4EWCDFTEMLQkAWbdVAWo82ZEAAAAASUVORK5CYII=',
  'base64',
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-cherry-'));

function createDatabase(file: string): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE topic (
        id TEXT PRIMARY KEY, name TEXT, active_node_id TEXT,
        last_activity_at INTEGER, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY, parent_id TEXT, topic_id TEXT, role TEXT, data TEXT,
        status TEXT, model_id TEXT, message_snapshot TEXT, stats TEXT,
        created_at INTEGER, updated_at INTEGER, deleted_at INTEGER
      );
      CREATE TABLE file_entry (
        id TEXT PRIMARY KEY, origin TEXT, name TEXT, ext TEXT, size INTEGER, external_path TEXT
      );
      CREATE TABLE chat_message_file_ref (
        id TEXT PRIMARY KEY, file_entry_id TEXT, source_id TEXT, role TEXT,
        created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE pin (entity_type TEXT, entity_id TEXT);
      CREATE TABLE agent_session (
        id TEXT PRIMARY KEY, name TEXT, active_node_id TEXT,
        last_activity_at INTEGER, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER
      );
      CREATE TABLE agent_session_message (
        id TEXT PRIMARY KEY, session_id TEXT, parent_id TEXT, role TEXT, data TEXT,
        status TEXT, model_id TEXT, message_snapshot TEXT, stats TEXT,
        created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE agent_session_message_part (
        id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, seq INTEGER,
        type TEXT, payload TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE agent_session_message_file_ref (
        id TEXT PRIMARY KEY, file_entry_id TEXT, source_id TEXT, role TEXT,
        created_at INTEGER, updated_at INTEGER
      );
    `);
    const topic = db.prepare(
      'INSERT INTO topic (id, name, active_node_id, last_activity_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    topic.run('topic-1', 'Cherry chat', 'm5', 5000, 1000, 5000);
    const message = db.prepare(
      `INSERT INTO message
        (id, parent_id, topic_id, role, data, status, model_id, message_snapshot, stats, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertMessage = (
      id: string,
      parent: string | null,
      role: string,
      parts: unknown[],
      createdAt: number,
      extra: { status?: string; modelId?: string; snapshot?: unknown; stats?: unknown } = {},
    ) =>
      message.run(
        id,
        parent,
        'topic-1',
        role,
        JSON.stringify({ parts }),
        extra.status ?? 'success',
        extra.modelId ?? null,
        extra.snapshot ? JSON.stringify(extra.snapshot) : null,
        extra.stats ? JSON.stringify(extra.stats) : null,
        createdAt,
        createdAt,
      );
    insertMessage('root-1', null, 'root', [], 900);
    insertMessage('m1', 'root-1', 'user', [{ type: 'text', text: 'What is the answer?' }], 1000);
    insertMessage(
      'm2',
      'm1',
      'assistant',
      [
        { type: 'reasoning', text: 'Thinking it through.' },
        { type: 'text', text: 'Answer one.' },
        {
          type: 'dynamic-tool',
          toolCallId: 'call-1',
          toolName: 'read',
          state: 'output-available',
          input: { path: 'a.txt' },
          output: 'file contents',
        },
        { type: 'text', text: 'Final answer.' },
      ],
      2000,
      {
        modelId: 'openai::gpt-x',
        snapshot: { id: 'assistant-1', name: 'Assistant', model: { id: 'gpt-x', name: 'GPT X', provider: 'openai' } },
        stats: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          inputTokenDetails: { cacheReadTokens: 2 },
          outputTokenDetails: { reasoningTokens: 3 },
        },
      },
    );
    insertMessage('m3', 'm1', 'assistant', [{ type: 'text', text: 'Other answer.' }], 1500);
    insertMessage(
      'm4',
      'm2',
      'user',
      [
        { type: 'text', text: 'Look at this.' },
        {
          type: 'file',
          url: 'file:///shot.png',
          mediaType: 'image/png',
          filename: 'shot.png',
          providerMetadata: { cherry: { fileEntryId: 'file-1' } },
        },
      ],
      3000,
    );
    insertMessage('m5', 'm4', 'assistant', [{ type: 'text', text: 'Got it.' }], 4000);

    db.prepare('INSERT INTO file_entry (id, origin, name, ext, size, external_path) VALUES (?, ?, ?, ?, ?, ?)').run(
      'file-1',
      'internal',
      'shot',
      'png',
      PNG.length,
      null,
    );
    db.prepare(
      'INSERT INTO chat_message_file_ref (id, file_entry_id, source_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('ref-1', 'file-1', 'm4', 'attachment', 3000, 3000);
    db.prepare('INSERT INTO pin (entity_type, entity_id) VALUES (?, ?)').run('topic', 'topic-1');

    db.prepare(
      'INSERT INTO agent_session (id, name, active_node_id, last_activity_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('agent-1', 'Agent run', 'am2', 7000, 6000, 7000);
    const agentMessage = db.prepare(
      `INSERT INTO agent_session_message
        (id, session_id, parent_id, role, data, status, model_id, message_snapshot, stats, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    agentMessage.run('aroot', 'agent-1', null, 'root', '{}', 'success', null, null, null, 5900, 5900);
    agentMessage.run('am1', 'agent-1', 'aroot', 'user', '{}', 'success', null, null, null, 6000, 6000);
    agentMessage.run(
      'am2',
      'agent-1',
      'am1',
      'assistant',
      '{}',
      'success',
      'openai::gpt-x',
      JSON.stringify({
        id: 'assistant-1',
        name: 'Assistant',
        model: { id: 'gpt-x', name: 'GPT X', provider: 'openai' },
      }),
      JSON.stringify({ inputTokens: 4, outputTokens: 2, totalTokens: 6 }),
      6500,
      6500,
    );
    const part = db.prepare(
      `INSERT INTO agent_session_message_part
        (id, message_id, session_id, seq, type, payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertPart = (id: string, messageId: string, seq: number, payload: unknown) =>
      part.run(id, messageId, 'agent-1', seq, (payload as { type: string }).type, JSON.stringify(payload), 6500, 6500);
    insertPart('p1', 'am1', 0, { type: 'text', text: 'Do the task.' });
    insertPart('p2', 'am2', 0, { type: 'text', text: 'Working.' });
    insertPart('p3', 'am2', 1, {
      type: 'dynamic-tool',
      toolCallId: 'call-agent',
      toolName: 'bash',
      state: 'output-available',
      input: { command: 'echo 42' },
      output: '42',
    });
    insertPart('p4', 'am2', 2, { type: 'text', text: 'Done.' });
    db.prepare('INSERT INTO pin (entity_type, entity_id) VALUES (?, ?)').run('session', 'agent-1');
  } finally {
    db.close();
  }
}

const dbFile = path.join(tmp, 'cherrystudio.sqlite');
createDatabase(dbFile);
const dbBytes = fs.readFileSync(dbFile);
const zipFile = path.join(tmp, 'cherry-studio.20261214.host.linux.zip');
fs.writeFileSync(
  zipFile,
  makeZip([
    { name: 'metadata.json', data: JSON.stringify({ version: 7 }) },
    { name: 'Data/cherrystudio.sqlite', data: dbBytes, deflate: true },
    { name: 'Data/Files/file-1.png', data: PNG },
    { name: 'cache.json', data: '{}' },
  ]),
);

describe('scanning a Cherry Studio backup', () => {
  it('lists topic chats and agent sessions, with counts and pins', () => {
    const summary = scanCherryExport(zipFile);
    expect(summary.chats.map((chat) => chat.id)).toEqual(['agent:agent-1', 'topic:topic-1']);
    expect(summary.chats[0]).toMatchObject({
      title: 'Agent run',
      messages: 2,
      attachments: 0,
      pinned: true,
      kind: 'agent',
    });
    expect(summary.chats[1]).toMatchObject({
      title: 'Cherry chat',
      messages: 5,
      attachments: 1,
      pinned: true,
    });
    expect(summary.chats[1].kind).toBeUndefined();

    const known = scanCherryExport(zipFile, new Set(['topic:topic-1']));
    expect(known.chats.find((chat) => chat.id === 'topic:topic-1')?.imported).toBe(true);
    expect(known.chats.find((chat) => chat.id === 'agent:agent-1')?.imported).toBeUndefined();
  });

  it('reads a direct cherrystudio.sqlite file', () => {
    expect(scanCherryExport(dbFile).chats.map((chat) => chat.id)).toEqual(['agent:agent-1', 'topic:topic-1']);
  });

  it('explains old data.json backups and archives without a database', () => {
    const legacy = path.join(tmp, 'old.zip');
    fs.writeFileSync(legacy, makeZip([{ name: 'data.json', data: '{}' }]));
    expect(() => scanCherryExport(legacy)).toThrow(/old Cherry Studio backup/);

    const empty = path.join(tmp, 'not-cherry.zip');
    fs.writeFileSync(empty, makeZip([{ name: 'readme.txt', data: 'hello' }]));
    expect(() => scanCherryExport(empty)).toThrow(/no cherrystudio\.sqlite/);
  });
});

describe('importing a Cherry Studio conversation', () => {
  it('writes the active branch with thinking, tool calls and an attachment', async () => {
    const rootDir = path.join(tmp, 'chats-topic');
    const progress: number[] = [];
    const imported = await importCherryChats({
      path: zipFile,
      ids: ['topic:topic-1'],
      rootDir,
      onProgress: (done) => progress.push(done),
    });
    expect(imported).toHaveLength(1);
    expect(progress).toEqual([1]);
    const [chat] = imported;
    expect(chat).toMatchObject({ sourceId: 'topic:topic-1', title: 'Cherry chat', pinned: true });

    const manager = SessionManager.open(chat.sessionFile, undefined, chat.cwd);
    expect(manager.getSessionName()).toBe('Cherry chat');
    const messages = manager.buildSessionProjection().messages;
    const serialized = JSON.stringify(messages);
    expect(serialized).toContain('What is the answer?');
    expect(serialized).toContain('Thinking it through.');
    expect(serialized).toContain('Answer one.');
    expect(serialized).toContain('Final answer.');
    expect(serialized).toContain('file contents');
    expect(serialized).toContain('Look at this.');
    expect(serialized).toContain('Got it.');
    // The active path (m1 → m2 → m4 → m5) excludes the other branch.
    expect(serialized).not.toContain('Other answer.');
    expect(messages.some((message) => message.role === 'toolResult')).toBe(true);
    expect(messages.some((message) => message.role === 'assistant' && message.stopReason === 'toolUse')).toBe(true);
    expect(fs.existsSync(chat.sessionFile)).toBe(true);

    const withImage = messages.find(
      (message) =>
        message.role === 'user' && 'content' in message && JSON.stringify(message.content).includes('Look at this.'),
    );
    const decoded = decodeUserContent((withImage && 'content' in withImage ? withImage.content : undefined) as never);
    expect(decoded.attachments[0]).toMatchObject({ kind: 'image', name: 'shot.png' });
  });

  it('imports an agent session with its split tool step', async () => {
    const rootDir = path.join(tmp, 'chats-agent');
    const [chat] = await importCherryChats({ path: zipFile, ids: ['agent:agent-1'], rootDir });
    expect(chat).toMatchObject({ sourceId: 'agent:agent-1', title: 'Agent run', pinned: true });
    const manager = SessionManager.open(chat.sessionFile, undefined, chat.cwd);
    const messages = manager.buildSessionProjection().messages;
    const serialized = JSON.stringify(messages);
    expect(serialized).toContain('Do the task.');
    expect(serialized).toContain('Working.');
    expect(serialized).toContain('42');
    expect(serialized).toContain('Done.');
    expect(messages.some((message) => message.role === 'toolResult')).toBe(true);
    expect(messages.filter((message) => message.role === 'assistant')).toHaveLength(2);
  });

  it('imports every conversation when no ids are given', async () => {
    const rootDir = path.join(tmp, 'chats-all');
    const imported = await importCherryChats({ path: zipFile, ids: [], rootDir });
    expect(imported.map((chat) => chat.sourceId).sort()).toEqual(['agent:agent-1', 'topic:topic-1']);
  });

  it('refuses ids that do not name a Cherry conversation', async () => {
    await expect(
      importCherryChats({ path: zipFile, ids: ['topic'], rootDir: path.join(tmp, 'chats-bad') }),
    ).rejects.toThrow(/Invalid conversation id/);
  });

  it('imports through the host once, and deleting the session takes its folder', async () => {
    const hub = new SessionHub({
      dataDir: path.join(tmp, 'data'),
      agentDir: path.join(tmp, 'agent'),
      demoModel: true,
      emit: () => {},
    });
    await hub.init();
    try {
      expect(hub.scanCherryExport(zipFile).chats).toHaveLength(2);
      const [meta] = await hub.importCherryChats({ path: zipFile, ids: ['topic:topic-1'] });
      expect(meta).toMatchObject({
        kind: 'chat',
        title: 'Cherry chat',
        cherryStudioId: 'topic:topic-1',
        pinned: true,
      });
      expect(meta.cwd.startsWith(path.join(tmp, 'data', 'chats'))).toBe(true);
      const opened = await hub.open(meta.id);
      expect(JSON.stringify(opened.messages)).toContain('Final answer.');
      expect(hub.scanCherryExport(zipFile).chats.find((chat) => chat.id === 'topic:topic-1')?.imported).toBe(true);
      expect(await hub.importCherryChats({ path: zipFile, ids: ['topic:topic-1'] })).toEqual([]);
      await hub.remove(meta.id);
      expect(fs.existsSync(meta.cwd)).toBe(false);
    } finally {
      await hub.shutdown();
    }
  }, 60_000);
});
