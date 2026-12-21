// The Minutes page replaces the conversation area; leaving it must not shift the pane sideways.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

let app: ElectronApplication;
let page: Page;
let temporary: string;

test.beforeEach(async () => {
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-minutes-'));
  const dataDir = path.join(temporary, 'data');
  const electronProfile = path.join(temporary, 'electron-profile');
  fs.mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
  fs.mkdirSync(electronProfile, { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'cache', 'models-dev.json'),
    JSON.stringify({ fetchedAt: Date.now(), providers: {} }),
  );
  app = await electron.launch({
    executablePath: createRequire(path.resolve('package.json'))('electron') as string,
    args: [path.resolve('.'), '--demo', '--lang=en-US', `--user-data-dir=${electronProfile}`],
    env: {
      ...process.env,
      PI_DESKTOP_HOME: dataDir,
      PI_CODING_AGENT_DIR: path.join(temporary, 'agent'),
      PI_OFFLINE: '1',
    },
  });
  await expect.poll(() => fs.existsSync(path.join(dataDir, 'demo', 'todo-app'))).toBe(true);
  page = await app.firstWindow();
  await expect(page.getByPlaceholder('Describe a task or ask a question')).toBeVisible();
});

test.afterEach(async ({}, testInfo) => {
  if (page && testInfo.status !== testInfo.expectedStatus) {
    await testInfo.attach('window', { body: await page.screenshot(), contentType: 'image/png' });
  }
  await app?.close();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('leaving Minutes keeps the main pane width stable while it animates out', async () => {
  const aside = page.locator('aside');
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  await aside.getByRole('button', { name: 'Minutes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Exit', exact: true })).toBeVisible();

  await page.evaluate(() => {
    const state = window as unknown as { __paneWidths: number[] };
    state.__paneWidths = [];
    const started = performance.now();
    const sample = () => {
      const main = document.querySelector('main');
      if (main) state.__paneWidths.push(main.getBoundingClientRect().width);
      if (performance.now() - started < 600) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

  await aside.getByRole('button', { name: 'More', exact: true }).click();
  await aside.getByRole('button', { name: 'Customize', exact: true }).click();
  await page.waitForTimeout(700);

  const widths = await page.evaluate(() => (window as unknown as { __paneWidths: number[] }).__paneWidths);
  expect(widths.length).toBeGreaterThan(5);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(0.5);
});
