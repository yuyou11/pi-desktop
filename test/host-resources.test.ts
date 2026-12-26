import { expect, it, vi } from 'vitest';
import { sessionHandlers } from '../src/agent/handlers';
import type { SessionHub } from '../src/agent/hub';

it('announces a host resource change after the handler succeeds, not when it fails', async () => {
  const changed: string[] = [];
  const customize = {
    createSkill: vi.fn<() => Promise<{ name: string }>>(async () => ({ name: 'new-skill' })),
    deleteSkill: vi.fn<() => Promise<void>>(async () => {
      throw new Error('delete failed');
    }),
  };
  const hub = { customize, resourceChanged: (resource: string) => changed.push(resource) };
  const handlers = sessionHandlers(Promise.resolve(hub as unknown as SessionHub), () => null);

  await expect(handlers['customize:skillCreate']({}, null)).resolves.toEqual({ name: 'new-skill' });
  expect(changed).toEqual(['customize']);
  await expect(handlers['customize:skillDelete']('x', null)).rejects.toThrow('delete failed');
  expect(changed).toEqual(['customize']);
});

it('announces artifacts after a publish and a removal', async () => {
  const changed: string[] = [];
  const artifacts = {
    publish: vi.fn<() => Promise<void>>(async () => undefined),
    remove: vi.fn<() => Promise<void>>(async () => undefined),
    list: vi.fn<() => Promise<{ id: string }[]>>(async () => [{ id: 'a1' }]),
  };
  const hub = { artifacts, resourceChanged: (resource: string) => changed.push(resource) };
  const handlers = sessionHandlers(Promise.resolve(hub as unknown as SessionHub), () => null);

  await handlers['artifacts:publish']('a1');
  await expect(handlers['artifacts:remove']('a1', false)).resolves.toEqual([{ id: 'a1' }]);
  expect(changed).toEqual(['artifacts', 'artifacts']);
});
