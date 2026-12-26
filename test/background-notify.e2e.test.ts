// End-to-end: a real pi AgentSession with desktop-kit, driven by a scripted offline model.
// A background task that finishes while the session sits idle (its turn already ended)
// is recorded in the conversation, but does not start a new turn by itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import {
  fauxAssistantMessage as msg,
  fauxProvider,
  fauxText as text,
  fauxToolCall as call,
} from '@earendil-works/pi-ai';
import { createDesktopKit } from '../src/agent/desktop-kit';
import { toWireEvent } from '../src/agent/events';
import { applyPiEvent, emptySession, replay } from '../src/renderer/src/store/transcript';
import type { AgentMessage, PiEvent, SessionMeta, TaskUpdate } from '../src/shared/protocol';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-notify-'));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for `cond`, failing the test rather than hanging when it never comes true. */
async function until(cond: () => boolean, ms = 20_000) {
  for (let waited = 0; waited < ms; waited += 50) {
    if (cond()) return;
    await sleep(50);
  }
  expect(cond()).toBe(true);
}

/**
 * A real session in its own folder with the desktop kit and a scripted model: step `n`
 * is the model's n-th request of the session.
 */
async function makeSession(script: (step: number) => ReturnType<typeof msg>) {
  const cwd = fs.mkdtempSync(path.join(tmp, 'session-'));
  const agentDir = path.join(tmp, 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  // Offline: the test needs a model runtime, not the real catalog.
  const models = await ModelRuntime.create({
    authPath: path.join(agentDir, 'auth.json'),
    modelsPath: path.join(agentDir, 'models.json'),
    refreshOnCreate: false,
  });
  let step = 0;
  const faux = fauxProvider({
    provider: 'scripted',
    models: [{ id: 'm', name: 'Scripted', contextWindow: 100_000, maxTokens: 4_000 }],
    tokensPerSecond: 10_000,
  });
  const next = () => {
    faux.appendResponses([next]);
    step += 1;
    return script(step);
  };
  faux.setResponses([next]);
  models.registerNativeProvider(faux.provider);

  const tasks: TaskUpdate[] = [];
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [
      createDesktopKit({
        // bypass: the point of the test is the notification, not the permission card.
        state: { mode: 'bypass', profile: 'code', outputStyle: 'default', allowed: new Set() },
        ask: async () => ({ cancelled: true }),
        setMode: () => {},
        taskUpdate: (update) => tasks.push(update),
      }),
    ],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime: models,
    model: models.getModel('scripted', 'm')!,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(cwd),
    tools: ['+grep', '+find', '+ls'],
  });
  await session.bindExtensions({});
  const custom: any[] = [];
  const wire: PiEvent[] = [];
  session.subscribe((event: any) => {
    if (event.type === 'message_end' && event.message.role === 'custom') custom.push(event.message);
    const forwarded = toWireEvent(event);
    if (forwarded) wire.push(forwarded);
  });
  return { session, tasks, custom, wire };
}

const assistantTexts = (session: { messages: unknown }) =>
  (session.messages as any[])
    .filter((m) => m.role === 'assistant')
    .flatMap((m) =>
      (Array.isArray(m.content) ? m.content : []).filter((c: any) => c.type === 'text').map((c: any) => c.text),
    );

describe('background task notifications', () => {
  it('records a shell exit after the turn without waking the model, and delivers it on the next prompt', async () => {
    const { session, tasks, custom, wire } = await makeSession((step) =>
      step === 1
        ? msg(
            [
              call('pidesk_bg_shell', {
                command: 'node -e "setTimeout(() => console.log(\'bg-done\'), 800)"',
                description: 'Slow command',
              }),
            ],
            { stopReason: 'toolUse' },
          )
        : msg([text(`answer ${step}`)]),
    );

    await session.prompt('start a slow command in the background');
    // The turn ended on its own (step 2 answered), while the command still runs.
    expect(session.isIdle).toBe(true);
    expect(assistantTexts(session)).toContain('answer 2');
    expect(tasks.filter((t) => t.state !== 'running')).toEqual([]);
    expect(custom).toHaveLength(0);

    // Nobody prompts: the exit notification is recorded, not turned into a model round.
    await until(() => tasks.at(-1)?.state === 'done');
    await until(() => custom.length === 1);
    await sleep(300);
    expect(assistantTexts(session)).toEqual(['answer 2']);
    expect(custom).toHaveLength(1);
    expect(custom[0]).toMatchObject({
      customType: 'pi-desktop-task-notification',
      details: { title: 'Slow command', state: 'done' },
    });
    expect(custom[0].details).not.toHaveProperty('resumesAgent');
    expect(custom[0].content).toMatch(/exited with code 0/);
    expect(custom[0].content).toMatch(/bg-done/);
    expect(tasks.at(-1)).toMatchObject({ state: 'done', shell: { exitCode: 0 } });

    // The recorded event belongs after the answer, not in a user bubble, and leaves the session idle.
    const view = emptySession({ id: 's1' } as SessionMeta);
    for (const event of wire) applyPiEvent(view, event, 'normal');
    expect(wire.filter((e) => e.type === 'agent_start')).toHaveLength(1);
    expect(view.running).toBe(false);
    const shown = view.items.flatMap((item) => (item.kind === 'text' ? [item.text] : []));
    expect(shown).toEqual(['answer 2']);
    const eventAndReplies = () =>
      view.items.flatMap((item) => (item.kind === 'taskEvent' || item.kind === 'text' ? [item.text] : []));
    expect(eventAndReplies()).toEqual(['answer 2', expect.stringContaining('bg-done')]);
    const live = eventAndReplies();
    expect(live[1]).toContain('Background command "Slow command" exited with code 0');
    expect(live[1]).not.toContain('<task-notification');
    const taskEvents = view.items.filter((item) => item.kind === 'taskEvent');
    expect(taskEvents).toHaveLength(1);
    expect(taskEvents[0].task).toMatchObject({ title: 'Slow command', state: 'done' });
    replay(view, session.messages as unknown as AgentMessage[], 'normal');
    expect(eventAndReplies()).toEqual(live);
    // Only the prompt the test sent: the notification is a custom message and gets no bubble.
    const users = view.items.flatMap((item) => (item.kind === 'user' ? [item.text] : []));
    expect(users).toEqual(['start a slow command in the background']);
    expect(view.running).toBe(false);

    // On the next user prompt the recorded notification is part of the context.
    await session.prompt('what happened?');
    expect(assistantTexts(session)).toEqual(['answer 2', 'answer 3']);
  }, 60_000);
});
