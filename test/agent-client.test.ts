import { expect, it, vi } from 'vitest';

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
