import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { serveArtifactPreview } from '../src/main/artifact-preview';

let temporary: string;
let site: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-artifact-preview-'));
  site = path.join(temporary, 'artifact', 'site');
  await fs.mkdir(site, { recursive: true });
  await fs.writeFile(path.join(site, 'index.html'), '<button>Prototype</button>');
  await fs.writeFile(path.join(site, 'script.js'), 'document.title = "Prototype";');
  await fs.writeFile(path.join(temporary, 'artifact', 'private.txt'), 'private');
  await fs.symlink(path.join(temporary, 'artifact'), path.join(site, 'linked'), 'junction');
});
afterEach(() => fs.rm(temporary, { recursive: true, force: true }));

const get = (route: string, options?: RequestInit) =>
  serveArtifactPreview(new Request(`pidesk-artifact://${route}`, options), 'example', Promise.resolve(site));

it('serves the saved entry and its scripts with a restrictive policy', async () => {
  const entry = await get('example/index.html?v=1');
  expect(entry.status).toBe(200);
  expect(entry.headers.get('content-security-policy')).toContain("form-action 'none'");
  expect(entry.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
  expect(await entry.text()).toContain('<button>');
  expect((await get('example/script.js')).headers.get('content-type')).toContain('javascript');
});

it('refuses other artifacts, symlinks, traversal, and writes', async () => {
  for (const route of [
    'another/index.html',
    'example/linked/private.txt',
    'example/%2e%2e%2fprivate.txt',
    'example/%2e%2e%20/private.txt',
    'example/index.html:other',
  ]) {
    expect((await get(route)).status).toBe(404);
  }
  expect((await get('example/index.html', { method: 'POST' })).status).toBe(404);
});
