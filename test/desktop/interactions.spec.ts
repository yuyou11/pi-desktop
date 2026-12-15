import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

let app: ElectronApplication;
let page: Page;
let temporary: string;
let previousClipboard: string | undefined;
const errors: string[] = [];

test.beforeEach(async () => {
  previousClipboard = undefined;
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desktop-ui-'));
  const dataDir = path.join(temporary, 'data');
  // Electron's own Chromium profile is isolated for tests only; the app's data is PI_DESKTOP_HOME.
  const electronProfile = path.join(temporary, 'electron-profile');
  fs.mkdirSync(electronProfile, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'cache', 'models-dev.json'),
    JSON.stringify({
      fetchedAt: Date.now(),
      providers: {
        openai: [
          { id: 'editable-model', context: 200000, output: 32000, cost: { input: 5, output: 10 } },
          { id: 'gpt-image-1', context: 0, output: 0 },
        ],
      },
    }),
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
  const actualUserData = await app.evaluate(({ app: application }) => application.getPath('userData'));
  expect(fs.realpathSync(actualUserData)).toBe(fs.realpathSync(electronProfile));
  // App data lives in PI_DESKTOP_HOME; Electron's Chromium profile is only for the browser internals.
  await expect.poll(() => fs.existsSync(path.join(dataDir, 'demo', 'todo-app'))).toBe(true);
  previousClipboard = await app.evaluate(({ clipboard }) => clipboard.readText());
  errors.length = 0;
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await expect(page.getByPlaceholder('Describe a task or ask a question')).toBeVisible();
});

test.afterEach(async ({}, testInfo) => {
  if (page && testInfo.status !== testInfo.expectedStatus) {
    await testInfo.attach('window', { body: await page.screenshot(), contentType: 'image/png' });
  }
  if (app) {
    if (previousClipboard !== undefined)
      await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), previousClipboard);
    await app.close();
  }
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('the composer model picker scrolls a long list and shrinks to fit filtered results', async () => {
  const modelCount = 30;
  await page.evaluate(async (count) => {
    await window.piDesktop.invoke('models:endpointSave', {
      id: 'test-picker',
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      models: Array.from({ length: count }, (_, i) => ({ id: `picker-model-${i + 1}` })),
    });
  }, modelCount);

  await page.locator('[data-shortcut=model]').click();
  const search = page.getByPlaceholder('Search models…');
  const picker = page.getByRole('dialog').filter({ has: search });
  const list = picker.getByRole('listbox');
  const manage = picker.getByRole('button', { name: 'Manage models…' });
  const pickerHeight = () => picker.evaluate((el: HTMLElement) => el.offsetHeight);
  await expect(picker.getByRole('option', { name: 'picker-model-30', exact: true })).toBeAttached();
  await expect.poll(pickerHeight).toBeLessThanOrEqual(480);
  expect(await list.evaluate((el) => el.scrollHeight)).toBeGreaterThan(await list.evaluate((el) => el.clientHeight));
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(search).toBeInViewport();
  await expect(manage).toBeInViewport();

  await search.fill('picker-model-30');
  await expect(picker.getByRole('option')).toHaveCount(1);
  await expect.poll(pickerHeight).toBeLessThan(200);
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await expect(manage).toBeInViewport();
  expect(errors).toEqual([]);
});

test('Diff Since switches scopes and searches branch bases without changing the session target', async ({}, testInfo) => {
  await page.getByPlaceholder('Describe a task or ask a question').fill('日期显示少了一个月，帮我修一下');
  await page.getByPlaceholder('Describe a task or ask a question').press('Enter');
  await expect(page.getByRole('button', { name: 'Rewind to here', exact: true })).toBeEnabled({ timeout: 45_000 });
  const meta = await page.evaluate(async () => (await window.piDesktop.invoke('sessions:list'))[0]);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Diff Test', '-c', 'user.email=diff@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd: meta.cwd, encoding: 'utf8', stdio: 'pipe' },
    ).trim();
  git('add', '-A');
  git('commit', '-m', 'Demo changes');
  git('branch', 'diff-search-base', meta.baseCommit!);
  fs.writeFileSync(path.join(meta.cwd, 'since-working.txt'), 'working tree only\n');

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+d' : 'Control+d');
  const diff = page.getByRole('tabpanel', { name: 'Changes' });
  const since = diff.getByRole('button', { name: 'Compare against…', exact: true });
  const paths = diff.getByRole('navigation', { name: 'Changed files' });
  const file = (name: string) => paths.locator(`[data-item-path="${name}"]`);
  await expect(file('since-working.txt')).toBeVisible();
  await expect(diff.getByRole('navigation', { name: 'Commits', exact: true })).toContainText('Demo changes');
  await since.click();
  await expect(page.getByRole('menuitem', { name: /Last commit/ })).toContainText('+1');
  await page.getByRole('menuitem', { name: new RegExp(`^${meta.baseBranch}`) }).hover();
  const search = page.getByPlaceholder('Search branch bases…');
  await expect(search).toBeFocused();
  await expect(page.getByRole('option')).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath('diff-since-menu.png') });
  await search.fill('no-such-branch');
  await expect(page.getByText('No matching branches', { exact: true })).toBeVisible();
  await search.fill('diff-search');
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('option')).toContainText(/ · [0-9a-f]{7,} · /);
  await search.press('ArrowLeft');
  await expect(search).toBeFocused();
  await search.press('Enter');
  await expect(since).toContainText('diff-search-base');
  await expect(file('src/utils/date.js')).toBeVisible();
  const unchanged = await page.evaluate(
    async (id) => (await window.piDesktop.invoke('sessions:list')).find((s) => s.id === id),
    meta.id,
  );
  expect(unchanged?.baseBranch).toBe(meta.baseBranch);
  expect(unchanged?.baseCommit).toBe(meta.baseCommit);

  await since.click();
  await page.getByRole('menuitem', { name: /Last commit/ }).click();
  await expect(since).toContainText('Last commit');
  await expect(since).toContainText('+1');
  await expect(file('since-working.txt')).toBeVisible();
  await expect(file('src/utils/date.js')).toHaveCount(0);
  await expect(diff.getByRole('navigation', { name: 'Commits', exact: true })).toHaveCount(0);
  await expect(diff.getByText('working tree only', { exact: true })).toBeVisible();
  fs.writeFileSync(path.join(meta.cwd, 'since-working.txt'), 'working tree only\nrefreshed line\n');
  await diff.getByRole('button', { name: 'Panel options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Refresh', exact: true }).click();
  await expect(since).toContainText('+2');
  await expect(diff.getByText('refreshed line', { exact: true })).toBeVisible();

  await since.click();
  await page.getByRole('menuitem', { name: /Last turn/ }).click();
  await expect(since).toContainText('Last turn');
  await expect(file('src/utils/date.js')).toBeVisible();
  await expect(file('since-working.txt')).toHaveCount(0);
  // Closing and reopening the card must not silently change the comparison.
  await page.getByRole('button', { name: 'Close Changes', exact: true }).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+d' : 'Control+d');
  await expect(since).toContainText('Last turn');
  expect(errors).toEqual([]);
});

test('file menus, preview excerpts, diff comments, send, fork and rewind', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(2200, 1200));
  await page.getByPlaceholder('Describe a task or ask a question').fill('日期显示少了一个月，帮我修一下');
  await page.getByPlaceholder('Describe a task or ask a question').press('Enter');
  await expect(page.getByRole('button', { name: 'Rewind to here', exact: true })).toBeEnabled({ timeout: 45_000 });
  const sourceId = await page.evaluate(async () => (await window.piDesktop.invoke('sessions:list'))[0].id);

  await page.getByRole('button', { name: 'Show right workspace' }).click();
  await page.getByRole('tabpanel', { name: 'New tab' }).getByRole('button', { name: 'Files', exact: true }).click();
  // Inside the Files tab: the tree on the left, the open file on the right.
  const files = page.getByRole('tabpanel', { name: 'Files' });
  const row = (scope: typeof files, path: string) => scope.locator(`[data-item-path="${path}"]`);
  const src = row(files, 'src/');
  await expect(src).toBeVisible();
  await src.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Attach as context', exact: true }).click();
  await expect(page.getByLabel('Attached context and comments')).toContainText('src/');
  await src.click();
  await row(files, 'src/utils/').click();
  const date = row(files, 'src/utils/date.js');
  await date.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Relative path', exact: true }).click();
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('src/utils/date.js');
  await date.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open in', exact: true }).press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Terminal', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await date.click();

  // Lines are picked by their number in the gutter; the composer opens under them.
  const line = (scope: typeof files, n: number) => scope.locator(`[data-line-type][data-column-number="${n}"]`).first();
  await line(files, 2).click();
  await page.getByRole('button', { name: 'Attach as context', exact: true }).click();
  await expect(page.getByLabel('Attached context and comments')).toContainText('Excerpt');
  await line(files, 3).click();
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await page.getByLabel('Comment on the selection').fill('Preview review comment');
  await page.getByRole('button', { name: 'Add to input box', exact: true }).click();
  await expect(page.getByLabel('Attached context and comments')).toContainText('Preview review comment');

  // A single click previews (italic tab, replaced by the next click); a double click keeps the tab.
  const tabs = files.getByRole('tab');
  await expect(tabs).toHaveCount(1);
  await expect(files.locator('[role=tab] span.italic')).toHaveCount(1);
  await row(files, 'src/utils/date.js').dblclick();
  await expect(files.locator('[role=tab] span.italic')).toHaveCount(0);
  await row(files, 'README.md').click();
  await expect(tabs).toHaveCount(2);
  await row(files, 'package.json').click();
  await expect(tabs).toHaveCount(2);
  await expect(files.locator('[role=tab] span.italic')).toHaveText('package.json');
  await files.getByRole('button', { name: 'Hide file tree', exact: true }).click();
  await expect(row(files, 'README.md')).toHaveCount(0);
  await files.getByRole('button', { name: 'Show file tree', exact: true }).click();
  await expect(row(files, 'README.md')).toBeVisible();
  // Find: in the open file (Enter steps), or in every file of the project.
  const find = files.getByRole('search');
  await files.getByRole('button', { name: /Find in files/ }).click();
  await page.keyboard.type('name');
  await expect(find).toContainText('1/');
  await find.getByRole('button', { name: 'All files' }).click();
  await expect(files.getByLabel('Search results')).toBeVisible();
  await files.getByLabel('Search results').getByRole('button').first().click();
  await expect(tabs.first()).toBeVisible();
  await find.getByRole('button', { name: 'Close search' }).click();
  await expect(find).toHaveCount(0);
  await expect(row(files, 'package.json')).toBeVisible();
  // The keyboard shortcut opens the project search from anywhere.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+F' : 'Control+Shift+F');
  await expect(files.getByPlaceholder('Search in all files')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(find).toHaveCount(0);

  await page.getByRole('button', { name: 'Close Files', exact: true }).click();
  // Panels stay closed until the user asks for them (Ctrl/Cmd+D or the header button).
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+d' : 'Control+d');
  const diff = page.getByRole('tabpanel', { name: 'Changes' });
  await expect(diff).toBeVisible();
  await diff.locator('[data-line-type="change-addition"][data-column-number]').first().click();
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await page.getByLabel('Comment on the selection').fill('Diff review comment');
  await page.getByRole('button', { name: 'Add to input box', exact: true }).click();
  await expect(page.getByLabel('Attached context and comments')).toContainText('Diff review comment');
  const changedFiles = page.getByRole('navigation', { name: 'Changed files' });
  await row(changedFiles, 'src/utils/date.js').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Attach as context', exact: true }).click();
  await row(changedFiles, 'src/utils/').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Attach as context', exact: true }).click();
  await expect(page.getByLabel('Attached context and comments')).toContainText('src/utils/');

  // Every file folds or unfolds at once, and Open in lists what can open the folder.
  await diff.getByRole('button', { name: 'Panel options' }).click();
  await page.getByRole('menuitem', { name: 'Collapse all', exact: true }).click();
  await expect(diff.locator('[data-line-type]')).toHaveCount(0);
  await diff.getByRole('button', { name: 'Panel options' }).click();
  await page.getByRole('menuitem', { name: 'Expand all', exact: true }).click();
  await expect(diff.locator('[data-line-type]').first()).toBeVisible();
  await diff.getByRole('button', { name: 'Open in…', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Terminal', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  // Focus goes back to the Open in button once the menu has closed; wait for that before moving on.
  await expect(page.getByRole('menuitem', { name: 'Terminal', exact: true })).toHaveCount(0);
  await diff.getByRole('button', { name: /Find in the diff/ }).click();
  await page.keyboard.type('getMonth');
  await expect(diff.getByRole('search')).toContainText('1/');
  // The first hit follows the last keystroke; Enter steps from there.
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await expect(diff.getByRole('search')).toContainText('2/');

  await page.getByPlaceholder('Type / for commands').press('Enter');
  await expect(page.getByRole('button', { name: 'Rewind to here', exact: true })).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Rewind to here', exact: true }).last()).toBeEnabled();
  const sent = await page.evaluate(async (id) => {
    const opened = await window.piDesktop.invoke('sessions:open', id);
    return opened.messages.filter((message) => message.role === 'user').at(-1)?.content;
  }, sourceId);
  expect(JSON.stringify(sent)).toContain('Attached context:');
  expect(JSON.stringify(sent)).toContain('Preview review comment');
  expect(JSON.stringify(sent)).toContain('Diff review comment');
  // The composer starts empty again; the sent message keeps its own, read-only, cards in the transcript.
  const composer = page.locator('[data-composer-input]').locator('xpath=../..');
  await expect(composer.getByLabel('Attached context and comments')).toHaveCount(0);

  await page.getByRole('button', { name: 'Branch from here', exact: true }).last().click();
  await expect(page.getByPlaceholder('Type / for commands')).toHaveValue(/Attached context:/);
  const sessions = await page.evaluate(() => window.piDesktop.invoke('sessions:list'));
  const branch = sessions.find((session) => session.id !== sourceId && session.title.endsWith('· branch'));
  expect(branch).toBeDefined();
  const original = await page.evaluate((id) => window.piDesktop.invoke('sessions:open', id), sourceId);
  expect(original.messages.filter((message) => message.role === 'user')).toHaveLength(2);

  await app.evaluate(
    ({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('session:focus', id),
    sourceId,
  );
  await expect(page.getByRole('button', { name: 'Rewind to here', exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'Rewind to here', exact: true }).last().click();
  await expect(page.getByRole('button', { name: 'Rewind to here', exact: true })).toHaveCount(1);
  const rewound = await page.evaluate((id) => window.piDesktop.invoke('sessions:open', id), sourceId);
  expect(rewound.messages.filter((message) => message.role === 'user')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('edits model context and free prices without catalog replacement', async () => {
  const settingsWindow = app.waitForEvent('window');
  await page.evaluate(async () => {
    await window.piDesktop.invoke('models:endpointSave', {
      id: 'test-editable',
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      models: [{ id: 'editable-model' }, { id: 'gpt-image-1' }],
    });
    await window.piDesktop.invoke('settings:open', 'models');
  });
  const settings = await settingsWindow;
  settings.on('pageerror', (error) => errors.push(error.message));
  await expect(settings.getByRole('heading', { name: 'Models', exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Edit', exact: true }).click();
  await settings.getByRole('button', { name: 'Edit model editable-model', exact: true }).click();
  const context = settings.getByLabel('Context size (tokens)', { exact: true });
  await context.fill('0');
  await settings.getByRole('button', { name: 'Apply changes', exact: true }).click();
  expect(await context.evaluate((element: HTMLInputElement) => element.validity.valid)).toBe(false);
  await context.fill('64000');
  await settings.getByLabel('Max output (tokens)', { exact: true }).fill('4000');
  await settings.getByLabel('Input price', { exact: true }).fill('0');
  await settings.getByLabel('Output price', { exact: true }).fill('0.25');
  await settings.getByRole('button', { name: 'Apply changes', exact: true }).click();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings.getByRole('dialog')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Edit', exact: true }).click();
  await settings.getByRole('button', { name: 'Edit model editable-model', exact: true }).click();
  await expect(settings.getByLabel('Context size (tokens)', { exact: true })).toHaveValue('64000');
  await expect(settings.getByLabel('Input price', { exact: true })).toHaveValue('0');
  await settings.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await settings.getByPlaceholder('Add a model ID by hand').fill('my-private-model');
  await settings.getByRole('button', { name: 'Add', exact: true }).click();
  await settings.getByLabel('Context size (tokens)', { exact: true }).fill('128000');
  await settings.getByLabel('Max output (tokens)', { exact: true }).fill('16000');
  await settings.getByLabel('Input price', { exact: true }).fill('0');
  await settings.getByLabel('Output price', { exact: true }).fill('0');
  await settings.getByRole('button', { name: 'Apply changes', exact: true }).click();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings.getByRole('dialog')).toHaveCount(0);
  const catalog = await settings.evaluate(() => window.piDesktop.invoke('models:catalog'));
  expect(catalog.errors).toEqual([]);
  expect(catalog.endpoints[0].models[0].cost).toMatchObject({ input: 0, output: 0.25 });
  expect(catalog.endpoints[0].models.find((model) => model.id === 'my-private-model')).toMatchObject({
    contextWindow: 128000,
    maxTokens: 16000,
    cost: { input: 0, output: 0 },
  });
  expect(errors).toEqual([]);
});

test('customize page: create a skill, switch it off, add and remove a connector', async () => {
  // Customize sits in the sidebar's "More" submenu unless it has been pinned.
  const sidebar = page.locator('aside');
  await sidebar.getByRole('button', { name: 'More', exact: true }).click();
  await sidebar.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'New skill', exact: true }).click();
  await page.getByPlaceholder('release-notes').fill('release-notes');
  await page.getByPlaceholder(/Write release notes/).fill('Write release notes from merged PRs');
  await page.getByPlaceholder(/List merged PRs/).fill('# Release notes\n\nList the merged PRs.');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const row = page
    .locator('div', { hasText: /^release-notes/ })
    .filter({ has: page.getByRole('switch') })
    .last();
  await expect(row).toBeVisible();
  await page.screenshot({ path: process.env.CUSTOMIZE_SHOT ?? path.join(temporary, 'customize.png') });
  await page.getByRole('switch', { name: 'Disable release-notes' }).click();
  await expect(page.getByRole('switch', { name: 'Enable release-notes' })).toBeVisible();

  await page.getByRole('tab', { name: /^Connectors/ }).click();
  await page.getByRole('button', { name: 'Add connector', exact: true }).click();
  await page.getByPlaceholder('filesystem', { exact: true }).fill('docs');
  await page.getByRole('radio', { name: 'Remote URL', exact: true }).click();
  await page.getByPlaceholder('https://example.com/mcp').fill('https://example.com/mcp');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('https://example.com/mcp')).toBeVisible();
  await page.getByRole('switch', { name: 'Disable' }).click();
  await expect(page.getByRole('switch', { name: 'Enable' })).toBeVisible();
  await page.getByText('docs', { exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('No connectors yet')).toBeVisible();

  await page.getByRole('tab', { name: /^Plugins/ }).click();
  await expect(page.getByText('No plugins yet')).toBeVisible();
  await page.getByRole('tab', { name: /^Subagents/ }).click();
  await expect(page.getByText('explore', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('scheduled tasks: pick a one-off date and time, then run it now', async () => {
  await page.getByRole('button', { name: 'Scheduled', exact: true }).click();
  await expect(page.getByText('No scheduled tasks yet')).toBeVisible();
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await page.getByPlaceholder('Daily code review').fill('nightly');
  await page.getByRole('textbox', { name: /Instruction/ }).fill('say hi from the schedule');

  await page.getByRole('combobox', { name: /Runs at/ }).click();
  await page.getByRole('option', { name: 'Run once' }).click();
  await page.getByRole('button', { name: /\d{4}\/\d+\/\d+|\d+\/\d+\/\d{4}|\d{4}-\d+-\d+/ }).click();
  await expect(page.getByRole('grid')).toBeVisible();
  await page.waitForTimeout(400); // let the popover finish fading in
  await page.screenshot({ path: process.env.SCHEDULE_SHOT ?? path.join(temporary, 'schedule-calendar.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Minute' }).click();
  await page.getByRole('option', { name: '07', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('nightly')).toBeVisible();
  await page.getByText('nightly').click();
  await page.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect(page.getByText('say hi from the schedule').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('selecting a reply offers Reply and a side chat that can pop out and pin', async () => {
  const box = page.getByPlaceholder('Describe a task or ask a question');
  await box.fill('日期显示少了一个月，帮我修一下');
  await box.press('Enter');
  await expect(page.getByRole('button', { name: 'Rewind to here', exact: true })).toBeEnabled({ timeout: 45_000 });

  const select = (locator = page.locator('.prose-chat').last()) =>
    locator.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });

  // Reply is typed in a draggable popup and lands in the composer as a card.
  await select();
  await page.getByRole('menuitem', { name: 'Reply' }).click();
  const prompt = page.getByTestId('selection-prompt');
  await expect(prompt).toHaveAttribute('data-mode', 'reply');
  const before = await prompt.boundingBox();
  const grip = await prompt.locator('header').boundingBox();
  await page.mouse.move(grip!.x + 40, grip!.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip!.x + 100, grip!.y + 60, { steps: 4 });
  await page.mouse.up();
  const after = await prompt.boundingBox();
  expect(Math.round(after!.x - before!.x)).toBe(60);
  expect(Math.round(after!.y - before!.y)).toBe(50);
  await prompt.getByLabel('Reply message').fill('这里能再解释下吗？');
  await prompt.getByLabel('Reply message').press('Enter');
  await expect(prompt).toHaveCount(0);
  const cards = page.getByLabel('Attached context and comments');
  await expect(cards.getByText('这里能再解释下吗？')).toBeVisible();
  await cards.getByRole('button', { name: /Remove/ }).click();

  // Send side chat is typed in the same popup, then the answer shows in the panel.
  await select();
  await page.getByRole('menuitem', { name: 'Send side chat' }).click();
  await expect(prompt).toHaveAttribute('data-mode', 'side');
  await prompt.getByLabel('Side chat message').fill('为什么这样改？');
  await prompt.getByLabel('Ask').click();
  await expect(prompt).toHaveCount(0); // the popup closes with the question, not with the answer
  const panel = page.getByTestId('side-chat');
  await expect(panel).toHaveAttribute('data-mode', 'embedded');
  await expect(panel.getByText('为什么这样改？')).toBeVisible();

  // Pop out: a second window shows the same thread; pin keeps it on top.
  const [popup] = await Promise.all([
    app.waitForEvent('window'),
    panel.getByRole('button', { name: 'Pop out as a window' }).click(),
  ]);
  await expect(popup.getByTestId('side-chat')).toHaveAttribute('data-mode', 'window');
  await expect(popup.getByText('为什么这样改？', { exact: true }).last()).toBeVisible();
  await expect(page.getByTestId('side-chat')).toHaveCount(0);
  await popup.getByRole('button', { name: 'Pin window' }).click();
  await expect(popup.getByRole('button', { name: 'Unpin' })).toBeVisible();
  const pinned = await app.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isAlwaysOnTop()).length,
  );
  expect(pinned).toBe(1);

  // Dock: back inside the session.
  await popup.getByRole('button', { name: 'Put back in the session' }).click();
  await expect(page.getByTestId('side-chat')).toHaveAttribute('data-mode', 'embedded');

  // /btw from the composer asks without sending anything to the session.
  const composer = page.locator('textarea[data-composer-input]');
  await composer.fill('/btw 一句话总结');
  await composer.press('Enter');
  await expect(page.getByTestId('side-chat').getByText('一句话总结')).toBeVisible();

  const overview = page.getByRole('button', { name: 'Session overview', exact: true });
  await overview.click();
  const menu = page.getByRole('dialog', { name: 'Session overview' });
  await menu.getByRole('button', { name: 'Summary', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Session overview' }).getByText('Working directory')).toBeVisible();
  await overview.click();
  const list = menu.getByRole('region', { name: 'Side chats' });
  await expect(list.getByRole('button', { name: '为什么这样改？' })).toBeVisible();
  await list.getByRole('button', { name: 'New side chat' }).click();
  const second = page.getByRole('tabpanel', { name: 'Side chat 2' });
  await expect(second).toBeVisible();
  await second.getByRole('textbox', { name: 'Side chat message' }).fill('第二个独立问题');
  await second.getByRole('button', { name: 'Send', exact: true }).click();
  const named = page.getByRole('tabpanel', { name: '第二个独立问题' });
  await expect(named.getByText('第二个独立问题')).toBeVisible();
  await expect(named.getByText('为什么这样改？')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close 第二个独立问题', exact: true }).click();
  await overview.click();
  await list.getByRole('button', { name: '第二个独立问题' }).click();
  await expect(named.getByText('第二个独立问题')).toBeVisible();
  await page.getByRole('tab', { name: '为什么这样改？' }).click();
  await expect(page.getByRole('tabpanel', { name: '为什么这样改？' }).getByText('一句话总结')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Radix menus and overlays skip their transitions and still unmount under reduced motion', async () => {
  await page.emulateMedia({ reducedMotion: 'reduce' });

  // Menu: the environment picker on the welcome composer.
  const env = page.getByRole('button', { name: 'Local', exact: true });
  await env.click();
  const menu = page.locator('[data-slot=dropdown-menu-content]');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS('animation-name', 'none');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // Closing by clicking outside takes the same fast unmount path.
  await env.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(900, 400);
  await expect(menu).toHaveCount(0);

  // Popover: thinking effort. Its slider only renders when the model offers more than one level.
  const effort = page.locator('[data-shortcut=effort]');
  await effort.click();
  const popover = page.locator('[data-slot=popover-content]');
  await expect(popover).toBeVisible();
  await expect(popover).toHaveCSS('animation-name', 'none');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // Dialog: the command palette.
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${mod}+K`);
  const dialog = page.locator('[data-slot=dialog-content]');
  const overlay = page.locator('[data-slot=dialog-overlay]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('animation-name', 'none');
  await expect(overlay).toHaveCSS('animation-name', 'none');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(overlay).toHaveCount(0);

  // Tooltip: the composer's attachment button.
  const attach = page.getByRole('button', { name: 'Files and MCP services' }).first();
  await attach.hover();
  const tooltip = page.locator('[data-slot=tooltip-content]');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveCSS('animation-name', 'none');
  await page.keyboard.press('Escape');
  await expect(tooltip).toHaveCount(0);
  expect(errors).toEqual([]);
});
