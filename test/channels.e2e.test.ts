// The IM bridge against a real hub: a chat creates a session, prompts it and gets the turn's answer
// back. Uses the offline demo model, so it needs no key and no network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ChannelService } from '../src/agent/channels/service';
import { SessionHub } from '../src/agent/hub';
import { Store } from '../src/agent/store';
import type { HostEvent } from '../src/shared/protocol';

let dir: string;
let agentDir: string;
let savedAgentDir: string | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-e2e-'));
  agentDir = path.join(dir, 'agent');
  fs.mkdirSync(path.join(dir, 'data', 'cache'), { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  // pi keeps sessions under its own agent dir; point it at the temp one so the test writes nothing real.
  fs.writeFileSync(
    path.join(dir, 'data', 'cache', 'models-dev.json'),
    JSON.stringify({ fetchedAt: Date.now(), providers: {} }),
  );
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

it('creates a session from the chat and answers the prompt with the turn text', async () => {
  let service: ChannelService;
  const hub = new SessionHub({
    dataDir: path.join(dir, 'data'),
    agentDir,
    demoModel: true,
    emit: (event) => service?.observe(event as HostEvent),
  });
  await hub.init();
  service = new ChannelService(hub, new Store(path.join(dir, 'data', 'channels')));
  const replies: string[] = [];
  (service as unknown as { reply: (chat: string, text: string) => Promise<void> }).reply = async (_chat, text) => {
    replies.push(text);
  };
  service['config'] = {
    telegram: { enabled: false, token: '', allow: ['42'], workplace: null },
    qq: { enabled: false, token: '', allow: ['42'], workplace: null },
    weixin: { enabled: false, token: '', allow: ['42'], workplace: null },
  };

  await service.deliver({ chatId: '42', text: '/new 测试会话' });
  expect(replies[0]).toContain('测试会话');
  expect(hub.list()).toHaveLength(1);

  await service.deliver({ chatId: '42', text: '修一下登录页' });
  const answer = replies.at(-1)!;
  expect(answer).not.toContain('without a text answer');
  expect(answer.length).toBeGreaterThan(20);
  await hub.shutdown();
}, 180_000);
