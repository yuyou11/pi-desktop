import { expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.mock('electron', () => ({ utilityProcess: { fork: () => ({}) } }));

const { AgentClient } = await import('../src/main/agent-client');

const init = () => ({ dataDir: '/tmp/data', agentDir: '/tmp/agent', demo: false, locale: 'en' as const });
const cannotFork = () => {
  throw new Error('cannot fork');
};

it('turns a synchronous utilityProcess fork failure into a rejected start promise', async () => {
  const client = new AgentClient('/agent.mjs', init, () => {}, undefined, cannotFork);
  await expect(client.start()).rejects.toThrow('cannot fork');
});

it('retries spawning after a synchronous failure instead of caching the rejection', async () => {
  let attempts = 0;
  const client = new AgentClient(
    '/agent.mjs',
    init,
    () => {},
    undefined,
    () => {
      attempts += 1;
      throw new Error('still cannot fork');
    },
  );

  await expect(client.start()).rejects.toThrow('still cannot fork');
  await expect(client.call('host:shutdown')).rejects.toThrow('still cannot fork');
  expect(attempts).toBe(2);
});

it('restarts a host that exits between ready and send without failing the call', async () => {
  const children: EventEmitter[] = [];
  const fork = () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      postMessage: (message: any) => void;
      kill: () => void;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.postMessage = (message: any) => {
      if (message.kind !== 'call') return;
      if (message.method === 'host:init') {
        child.emit('message', { kind: 'result', id: message.id, ok: true, value: null });
        // The first host dies right after it reported ready but before the next send.
        if (children.length === 1) child.emit('exit', 0);
      } else {
        child.emit('message', { kind: 'result', id: message.id, ok: true, value: 'done' });
      }
    };
    children.push(child);
    return child;
  };
  const client = new AgentClient('/agent.mjs', init, () => {}, undefined, fork as any);

  await expect(client.call('host:meta', 's1')).resolves.toBe('done');
  expect(children).toHaveLength(2);
});
