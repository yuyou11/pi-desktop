import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HostEvent } from '@shared/protocol';
import { SessionHub } from '../src/agent/hub';

/**
 * The prompt side of the feature: a knowledge base attached to a conversation
 * must put the knowledge tool instructions into that session's system prompt,
 * and detaching it must withdraw them again. Runs the real hub with the offline
 * demo model, so this asserts what the model actually receives.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-kb-prompt-'));
const agentDir = path.join(tmp, 'agent');
process.env.PI_CODING_AGENT_DIR = agentDir;

let hub: SessionHub;
let docs: string;
let sessionId: string;

const settled: string[] = [];
const events: HostEvent[] = [];

async function waitForSettle(after: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (settled.filter((id) => id === sessionId).length > after) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('session did not settle');
}

/**
 * Replay the transcript's system-message patches into the prompt the model
 * would see now: base prompt, later content, and named sections (null removes
 * a section, exactly as pi applies them).
 */
function systemPromptOf(id: string): string {
  const live = (
    hub as unknown as {
      live: Map<string, { runtime: { session: { systemPrompt: string; messages: Array<Record<string, any>> } } }>;
    }
  ).live.get(id);
  if (!live) throw new Error('session is not live');
  const session = live.runtime.session;
  let text = session.systemPrompt ?? '';
  const sections: Record<string, string | null> = {};
  for (const message of session.messages ?? []) {
    if (message.role !== 'system') continue;
    if (typeof message.content === 'string') text += `\n${message.content}`;
    else if (Array.isArray(message.content)) text += `\n${JSON.stringify(message.content)}`;
    if (message.sections) Object.assign(sections, message.sections);
  }
  for (const [name, value] of Object.entries(sections)) if (value) text += `\n<${name}>\n${value}\n</${name}>`;
  return text;
}

beforeAll(async () => {
  docs = path.join(tmp, 'docs');
  fs.mkdirSync(docs, { recursive: true });
  fs.writeFileSync(path.join(docs, 'auth.md'), '# Auth\n\nTokens expire after 15 minutes.\n');

  hub = new SessionHub({
    dataDir: path.join(tmp, 'data'),
    agentDir,
    demoModel: true,
    emit: (event) => {
      events.push(event);
      if (event.type === 'pi' && event.event.type === 'agent_settled') settled.push(event.sessionId);
    },
  });
  await hub.init();

  sessionId = (await hub.create({ kind: 'chat', projectPath: null })).id;
  await hub.open(sessionId);
  await hub.prompt(sessionId, { text: 'hello', attachments: [] }, 'steer');
  await waitForSettle(0);
});

afterAll(async () => {
  await hub.shutdown();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('knowledge prompt injection', () => {
  it('adds the knowledge tool instructions only while a base is attached', async () => {
    const before = systemPromptOf(sessionId);
    const attachedMarker = 'The user attached these local knowledge bases';
    expect(before).not.toContain(attachedMarker);

    const base = await hub.knowledge.create({ name: 'Handbook', imports: [{ path: docs, kind: 'folder' }] });
    hub.setKnowledge(sessionId, [base.id]);

    const settledBefore = settled.filter((id) => id === sessionId).length;
    await hub.prompt(sessionId, { text: 'what expires?', attachments: [] }, 'steer');
    await waitForSettle(settledBefore);
    const attached = systemPromptOf(sessionId);
    expect(attached).toContain(attachedMarker);
    expect(attached).toContain('pidesk_kb_search');
    expect(attached).toContain('Handbook');
    expect(attached).toContain('raw/');

    hub.setKnowledge(sessionId, []);
    const settledBeforeDetach = settled.filter((id) => id === sessionId).length;
    await hub.prompt(sessionId, { text: 'thanks', attachments: [] }, 'steer');
    await waitForSettle(settledBeforeDetach);
    const detached = systemPromptOf(sessionId);
    expect(detached).not.toContain(attachedMarker);
    expect(detached).not.toContain('Handbook');
  }, 60_000);

  it('keeps the selection on the session meta and filters unknown ids', async () => {
    const base = (await hub.knowledge.list())[0];
    const meta = hub.setKnowledge(sessionId, [base.id, 'kb_missing']);
    expect(meta.knowledgeBaseIds).toEqual([base.id]);
    expect(hub.meta(sessionId).knowledgeBaseIds).toEqual([base.id]);
  });

  it('restricts the search tool to attached bases', async () => {
    const all = hub.knowledge.list();
    const attached = all[0];
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other, { recursive: true });
    const unattached = await hub.knowledge.create({ name: 'Other', imports: [{ path: other, kind: 'folder' }] });

    const extension = (await import('../src/agent/knowledge/tools')).createKnowledgeExtension({
      list: () => hub.knowledge.list(),
      selected: () => [attached.id],
      // Reject the model call: this test is about scope, not embeddings.
      search: (ids, query) =>
        hub.knowledge.search(ids, query, { embed: () => Promise.reject(new Error('no model in test')) }),
      kind: () => 'chat',
      write: async () => {
        throw new Error('not used');
      },
      remove: async () => {
        throw new Error('not used');
      },
    });

    const registered: Array<{ name: string; execute: (id: string, params: unknown) => Promise<unknown> }> = [];
    const fakePi = {
      registerTool: (tool: { name: string; execute: (id: string, params: unknown) => Promise<unknown> }) =>
        registered.push(tool),
    } as unknown as Parameters<typeof extension>[0];
    extension(fakePi);

    const searchTool = registered.find((tool) => tool.name === 'pidesk_kb_search');
    expect(searchTool).toBeDefined();
    const result = (await searchTool!.execute('call-1', { query: 'anything', base: 'Other' })) as {
      content: Array<{ text: string }>;
    };
    // The unattached base must not be searched, so this is the empty-attached result,
    // not content from "Other" (which has no index anyway, but the id must not leak through).
    expect(result.content[0].text.length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain(unattached.id);
  }, 30_000);

  it('injects the write instructions only for writable bases in non-chat sessions', async () => {
    const base = (await hub.knowledge.list())[0];
    hub.setKnowledge(sessionId, [base.id]);
    const meta = hub.meta(sessionId);

    await hub.knowledge.update(base.id, { agentAccess: 'write' });
    expect(hub.knowledgePrompt({ ...meta, kind: 'chat' })).not.toContain('pidesk_kb_write');
    expect(hub.knowledgePrompt({ ...meta, kind: 'work' })).toContain('pidesk_kb_write');
    expect(hub.knowledgePrompt({ ...meta, kind: 'code' })).toContain('pidesk_kb_write');

    await hub.knowledge.update(base.id, { agentAccess: 'read' });
    expect(hub.knowledgePrompt({ ...meta, kind: 'work' })).not.toContain('pidesk_kb_write');
    hub.setKnowledge(sessionId, []);
  });

  it('accepts the knowledge bases picked on the new-conversation screen when creating a session', async () => {
    const base = (await hub.knowledge.list())[0];
    const created = await hub.create({
      kind: 'chat',
      projectPath: null,
      knowledgeBaseIds: [base.id, 'kb_missing'],
    });
    expect(created.knowledgeBaseIds).toEqual([base.id]);
    expect(hub.knowledgePrompt(created)).toContain('Handbook');
  });
});
