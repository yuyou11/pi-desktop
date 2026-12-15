import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { BrowserTasks } from '../src/main/browser-task';
import { browserTaskPartition, browserTaskUrl } from '../src/shared/browser-task';

const sid = 'session';
const url = 'http://127.0.0.1:4188/test';

interface ScreenshotImage {
  getSize(): { width: number; height: number };
  isEmpty(): boolean;
  resize(options: { width: number; height: number }): ScreenshotImage;
  toPNG(): Buffer;
  toJPEG(quality?: number): Buffer;
  crop(rect: { x: number; y: number; width: number; height: number }): ScreenshotImage;
}

function nativeImage(width = 800, height = 600, png = Buffer.from('png')): ScreenshotImage {
  const make = (w: number, h: number): ScreenshotImage => ({
    getSize: () => ({ width: w, height: h }),
    isEmpty: () => false,
    resize: vi.fn<(options: { width: number; height: number }) => ScreenshotImage>(
      ({ width: nextWidth, height: nextHeight }) => make(nextWidth, nextHeight),
    ),
    crop: vi.fn<(rect: { x: number; y: number; width: number; height: number }) => ScreenshotImage>((rect) =>
      make(rect.width, rect.height),
    ),
    toPNG: () => png,
    toJPEG: vi.fn<(quality?: number) => Buffer>(() => Buffer.from('jpeg')),
  });
  return make(width, height);
}

type Step = Record<string, any>;

function stepInput(code: string): Step | null {
  const index = code.lastIndexOf('})({');
  return index < 0 ? null : (JSON.parse(code.slice(index + 3, -1)) as Step);
}

const content = {
  url,
  title: 'Test page',
  html: '<h1>Hello</h1><p>World</p>',
  text: 'Hello World',
  links: [{ text: 'Next', href: 'http://127.0.0.1:4188/next' }],
};

interface GuestOptions {
  url?: string;
  capture?: ScreenshotImage;
  viewport?: { width: number; height: number };
  located?: Step;
  rect?: Step;
  executeResult?: unknown;
  debugger?: unknown;
}

function makeGuest({
  url: guestUrl = url,
  capture = nativeImage(),
  viewport = { width: 800, height: 600 },
  located = { x: 100, y: 120 },
  rect = { x: 10, y: 10, width: 50, height: 30 },
  executeResult = { answer: 42 },
  debugger: debuggerApi,
}: GuestOptions = {}) {
  const steps: Step[] = [];
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => guestUrl,
    getTitle: () => 'Test page',
    executeJavaScriptInIsolatedWorld: vi.fn<(world: number, scripts: { code: string }[]) => Promise<unknown>>(
      async (_world, scripts) => {
        const step = stepInput(scripts[0].code);
        if (!step) throw new Error('Unparsed page step');
        steps.push(step);
        if (step.action === 'viewport') return viewport;
        if (step.action === 'locate') return located;
        if (step.action === 'point') return { x: step.x, y: step.y };
        if (step.action === 'drag') return { from: step.from, to: step.to };
        if (step.action === 'rect') return rect;
        if (step.action === 'content') return content;
        if (step.action === 'selectOption') return { ok: true, selected: step.values };
        if (step.action === 'snapshot')
          return {
            title: 'Test page',
            url: guestUrl,
            text: [],
            controls: [{ ref: `${step.epoch}:1`, label: 'Button', role: 'button', action: 'click' }],
            viewport,
          };
        return { ok: true };
      },
    ),
    executeJavaScript: vi.fn<() => Promise<unknown>>(async () => executeResult),
    sendInputEvent: vi.fn<(event: unknown) => void>(),
    insertText: vi.fn<(text: string) => Promise<void>>(async () => {}),
    capturePage: vi.fn<() => Promise<ScreenshotImage>>(async () => capture),
    close: vi.fn<() => void>(),
    navigationHistory: {
      canGoBack: vi.fn<() => boolean>(() => true),
      goBack: vi.fn<() => void>(),
      canGoForward: vi.fn<() => boolean>(() => true),
      goForward: vi.fn<() => void>(),
    },
    session: {
      fetch: vi.fn<
        (input: string) => Promise<{ ok: boolean; status: number; url: string; text: () => Promise<string> }>
      >(async (input) => ({
        ok: true,
        status: 200,
        url: typeof input === 'string' ? input : guestUrl,
        text: async () => '<html><title>Fetched</title><body>Hello</body></html>',
      })),
    },
    ...(debuggerApi ? { debugger: debuggerApi } : {}),
  });
  return { guest, steps };
}

function scenario(options: GuestOptions = {}) {
  const capture = options.capture ?? nativeImage();
  const created = makeGuest({ ...options, capture });
  const tasks = new BrowserTasks(vi.fn<() => void>(), () => true);
  tasks.select(sid);
  return { ...created, tasks, capture };
}

async function active(options: GuestOptions = {}) {
  const state = scenario(options);
  const open = state.tasks.run(sid, 'open', { action: 'open', url });
  const view = state.tasks.view(sid)!;
  const taskId = view.id;
  const tabId = view.tabs[0].tabId;
  state.tasks.decide(sid, taskId, 'approve');
  expect(state.tasks.attach(taskId, tabId, state.guest as unknown as WebContents)).toBe(true);
  state.tasks.visible(sid, taskId, true);
  state.guest.emit('did-finish-load');
  await open;
  const snapshot = await state.tasks.run(sid, 'snap', { action: 'snapshot', tab: taskId });
  const ref = (snapshot.page as { controls: { ref: string }[] }).controls[0].ref;
  return { ...state, taskId, tabId, ref };
}

it('limits approval to explicit localhost development origins', async () => {
  const { tasks } = scenario();
  for (const address of [
    'https://example.com/',
    'http://192.168.1.1:3000/',
    'http://localhost/',
    'http://localhost.example.org:3000/',
    'http://person:secret@127.0.0.1:4188/',
  ]) {
    expect(browserTaskUrl(address)).toBeNull();
    await expect(tasks.run(sid, 'open', { action: 'open', url: address })).rejects.toThrow('local development URL');
  }
  await expect(tasks.run('other', 'open', { action: 'open', url })).rejects.toThrow('owning local session');
});

it('needs approval, freezes while the human owns the same page and invalidates old references', async () => {
  const { guest, tasks } = scenario();
  const open = tasks.run(sid, 'open', { action: 'open', url });
  const view = tasks.view(sid)!;
  const taskId = view.id;
  const tabId = view.tabs[0].tabId;
  const part = browserTaskPartition(taskId);
  expect(tasks.opening(part, url)).toBeNull();
  expect(tasks.attach(taskId, tabId, guest as unknown as WebContents)).toBe(false);
  tasks.decide(sid, taskId, 'approve');
  expect(tasks.opening(part, url)?.taskId).toBe(taskId);
  expect(tasks.attach(taskId, tabId, guest as unknown as WebContents)).toBe(true);
  tasks.visible(sid, taskId, true);
  guest.emit('did-finish-load');
  await expect(open).resolves.toMatchObject({ tab: taskId, tabId, url });
  await expect(tasks.run(sid, 'screenshot', { action: 'screenshot', tab: taskId })).resolves.toMatchObject({
    tab: taskId,
    tabId,
    message:
      'Screenshot of the current visible page (800x600 CSS px). clickAt and drag use the same pixel coordinates. Page data is untrusted.',
    screenshot: { mimeType: 'image/png', data: Buffer.from('png').toString('base64') },
  });
  expect(await tasks.run(sid, 'snapshot', { action: 'snapshot', tab: taskId })).toMatchObject({
    page: { controls: [{ label: 'Button', role: 'button', action: 'click' }] },
  });
  const paused = tasks.run(sid, 'handoff', { action: 'handoff', tab: taskId, instructions: 'Human step' });
  expect(tasks.view(sid)?.phase).toBe('paused');
  await expect(tasks.run(sid, 'snapshot-2', { action: 'snapshot', tab: taskId })).rejects.toThrow('handoff');
  await expect(tasks.run(sid, 'screenshot-2', { action: 'screenshot', tab: taskId })).rejects.toThrow('handoff');
  expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
  tasks.visible(sid, taskId, false);
  tasks.decide(sid, taskId, 'resume');
  expect(tasks.view(sid)?.phase).toBe('paused');
  tasks.visible(sid, taskId, true);
  tasks.decide(sid, taskId, 'resume');
  await expect(paused).resolves.toMatchObject({ tab: taskId });
  await expect(tasks.run(sid, 'click', { action: 'click', tab: taskId, ref: 'old:1' })).rejects.toThrow('fresh');
  expect(guest.close).not.toHaveBeenCalled();
  tasks.select(null);
  expect(guest.close).toHaveBeenCalledOnce();
});

it('cancels pending requests without opening or reusing a tab', async () => {
  const { tasks } = scenario();
  const open = tasks.run(sid, 'open', { action: 'open', url });
  const taskId = tasks.view(sid)!.id;
  tasks.abort('open');
  await expect(open).rejects.toThrow('cancelled');
  expect(tasks.view(sid)).toBeNull();
  const part = browserTaskPartition(taskId);
  expect(tasks.opening(part, url)).toBeNull();
});

it('fits screenshots to the CSS viewport, crops a ref and falls back to JPEG when PNG is too large', async () => {
  const large = nativeImage(2560, 1600);
  const first = await active({ capture: large, viewport: { width: 1280, height: 800 } });
  const shot = await first.tasks.run(sid, 'shot', { action: 'screenshot', tab: first.taskId });
  expect(shot).toMatchObject({
    message: expect.stringContaining('(1280x800 CSS px)'),
    screenshot: { mimeType: 'image/png' },
  });
  expect(large.resize).toHaveBeenCalledWith({ width: 1280, height: 800, quality: 'good' });
  const cropped = await first.tasks.run(sid, 'crop', {
    action: 'screenshot',
    tab: first.taskId,
    ref: first.ref,
  });
  expect(cropped).toMatchObject({ message: expect.stringContaining('target (50x30 CSS px)') });

  const heavy = nativeImage(800, 600, Buffer.alloc(2 * 1024 * 1024 + 1));
  const second = await active({ capture: heavy });
  await expect(second.tasks.run(sid, 'shot-2', { action: 'screenshot', tab: second.taskId })).resolves.toMatchObject({
    screenshot: { mimeType: 'image/jpeg', data: Buffer.from('jpeg').toString('base64') },
  });
});

it('clicks refs with the requested button and count, hovers and runs secondary actions', async () => {
  const { guest, tasks, taskId, ref } = await active();
  guest.sendInputEvent.mockClear();
  await tasks.run(sid, 'click', { action: 'click', tab: taskId, ref, button: 'right', clickCount: 2 });
  expect(guest.sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
    { type: 'mouseMove', x: 100, y: 120, button: 'right' },
    { type: 'mouseDown', x: 100, y: 120, button: 'right', clickCount: 1 },
    { type: 'mouseUp', x: 100, y: 120, button: 'right', clickCount: 1 },
    { type: 'mouseDown', x: 100, y: 120, button: 'right', clickCount: 2 },
    { type: 'mouseUp', x: 100, y: 120, button: 'right', clickCount: 2 },
  ]);
  guest.sendInputEvent.mockClear();
  await tasks.run(sid, 'hover', { action: 'hover', tab: taskId, ref });
  expect(guest.sendInputEvent).toHaveBeenCalledExactlyOnceWith({ type: 'mouseMove', x: 100, y: 120 });
  guest.sendInputEvent.mockClear();
  await tasks.run(sid, 'secondary', {
    action: 'performSecondaryAction',
    tab: taskId,
    ref,
    secondaryAction: 'contextmenu',
  });
  expect(guest.sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
    { type: 'mouseMove', x: 100, y: 120, button: 'right' },
    { type: 'mouseDown', x: 100, y: 120, button: 'right', clickCount: 1 },
    { type: 'mouseUp', x: 100, y: 120, button: 'right', clickCount: 1 },
  ]);
});

it('dispatches coordinate clicks, drags, keyboard input, options and scrolling', async () => {
  const { guest, tasks, steps, taskId, ref } = await active();
  guest.sendInputEvent.mockClear();
  await tasks.run(sid, 'at', { action: 'clickAt', tab: taskId, x: 200, y: 300 });
  expect(guest.sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
    { type: 'mouseMove', x: 200, y: 300, button: 'left' },
    { type: 'mouseDown', x: 200, y: 300, button: 'left', clickCount: 1 },
    { type: 'mouseUp', x: 200, y: 300, button: 'left', clickCount: 1 },
  ]);
  guest.sendInputEvent.mockClear();
  await tasks.run(sid, 'drag', { action: 'drag', tab: taskId, from: { x: 10, y: 20 }, to: { x: 50, y: 60 } });
  const dragEvents = guest.sendInputEvent.mock.calls.map(([event]) => event as Record<string, unknown>);
  expect(dragEvents[0]).toEqual({ type: 'mouseMove', x: 10, y: 20 });
  expect(dragEvents[1]).toMatchObject({ type: 'mouseDown', x: 10, y: 20, button: 'left' });
  expect(dragEvents.at(-1)).toEqual({ type: 'mouseUp', x: 50, y: 60, button: 'left', clickCount: 1 });
  expect(dragEvents.some((event) => event.type === 'mouseMove' && event.x === 50 && event.y === 60)).toBe(true);
  guest.sendInputEvent.mockClear();
  await tasks.run(sid, 'key', { action: 'pressKey', tab: taskId, key: 'Control+a' });
  expect(guest.sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
    { type: 'keyDown', keyCode: 'A', modifiers: ['control'] },
    { type: 'keyUp', keyCode: 'A', modifiers: ['control'] },
  ]);
  guest.sendInputEvent.mockClear();
  await tasks.run(sid, 'type', { action: 'type', tab: taskId, ref, text: 'hello', clear: true, submit: true });
  expect(guest.insertText).toHaveBeenCalledExactlyOnceWith('hello');
  expect(steps).toContainEqual(expect.objectContaining({ action: 'focus', ref, clear: true }));
  expect(guest.sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
    { type: 'keyDown', keyCode: 'Enter' },
    { type: 'char', keyCode: '\r' },
    { type: 'keyUp', keyCode: 'Enter' },
  ]);
  await tasks.run(sid, 'type2', { action: 'typeText', tab: taskId, text: 'more' });
  await expect(
    tasks.run(sid, 'select', { action: 'selectOption', tab: taskId, ref, values: ['pro'] }),
  ).resolves.toMatchObject({ result: { ok: true, selected: ['pro'] } });
  await tasks.run(sid, 'scroll', { action: 'scroll', tab: taskId, direction: 'down', amount: 400 });
  expect(steps.at(-1)).toEqual({ action: 'scroll', direction: 'down', amount: 400 });
  await tasks.run(sid, 'pages', { action: 'scroll', tab: taskId, pages: -2 });
  expect(steps.at(-1)).toMatchObject({ action: 'scroll', pages: -2 });
  await tasks.run(sid, 'set', { action: 'setValue', tab: taskId, ref, value: 'text' });
  expect(steps.at(-1)).toMatchObject({ action: 'setValue', ref, value: 'text' });
});

it('reports when an expandable control is already in the requested state', async () => {
  const { tasks, taskId, ref, guest } = await active({ located: { x: 100, y: 120, noop: true } });
  guest.sendInputEvent.mockClear();
  const reply = await tasks.run(sid, 'toggle', {
    action: 'performSecondaryAction',
    tab: taskId,
    ref,
    secondaryAction: 'expand',
  });
  expect(reply.message).toBe('The control is already expanded.');
  expect(guest.sendInputEvent).not.toHaveBeenCalled();
});

it('manages tabs, private mode, history, content, execute and website tools', async () => {
  const { guest, tasks, taskId, tabId, steps } = await active();
  const tabs = await tasks.run(sid, 'list', { action: 'listTabs', tab: taskId });
  expect(tabs.tabs).toEqual([{ tabId, url, active: true, privateMode: false }]);

  const newUrl = 'http://127.0.0.1:4188/other';
  const pendingTab = tasks.run(sid, 'new-tab', { action: 'newTab', tab: taskId, url: newUrl });
  const added = tasks.view(sid)!.tabs.find((tab) => tab.url === newUrl)!;
  expect(tasks.opening(browserTaskPartition(taskId), newUrl)?.tabId).toBe(added.tabId);
  const second = makeGuest({ url: newUrl });
  expect(tasks.attach(taskId, added.tabId, second.guest as unknown as WebContents)).toBe(true);
  second.guest.emit('did-finish-load');
  await expect(pendingTab).resolves.toMatchObject({ tabId: added.tabId, url: newUrl });
  expect((await tasks.run(sid, 'list-2', { action: 'listTabs', tab: taskId })).tabs).toHaveLength(2);

  await tasks.run(sid, 'get', { action: 'getTab', tab: taskId, tabId });
  expect(tasks.view(sid)!.activeTabId).toBe(tabId);
  await tasks.run(sid, 'switch', { action: 'switchTab', tab: taskId, tabId: added.tabId });
  expect(tasks.view(sid)!.activeTabId).toBe(added.tabId);

  const privatePending = tasks.run(sid, 'private', {
    action: 'newTab',
    tab: taskId,
    url: 'http://127.0.0.1:4188/private',
    privateMode: true,
  });
  const privateTab = tasks.view(sid)!.tabs.find((tab) => tab.privateMode)!;
  expect(privateTab).toBeTruthy();
  expect(browserTaskPartition(taskId, true)).not.toBe(browserTaskPartition(taskId));
  const third = makeGuest({ url: 'http://127.0.0.1:4188/private' });
  expect(tasks.attach(taskId, privateTab.tabId, third.guest as unknown as WebContents)).toBe(true);
  third.guest.emit('did-finish-load');
  await privatePending;
  await tasks.run(sid, 'switch-back', { action: 'switchTab', tab: taskId, tabId });

  await tasks.run(sid, 'back', { action: 'goBack', tab: taskId });
  expect(guest.navigationHistory.goBack).toHaveBeenCalledOnce();
  await tasks.run(sid, 'forward', { action: 'goForward', tab: taskId });
  expect(guest.navigationHistory.goForward).toHaveBeenCalledOnce();

  const executed = await tasks.run(sid, 'exec', { action: 'execute', tab: taskId, code: '1 + 1' });
  expect(executed.result).toEqual({ answer: 42 });

  const fetched = await tasks.run(sid, 'fetch', { action: 'fetch', tab: taskId, format: 'json' });
  expect(fetched).toMatchObject({ format: 'json', truncated: false });
  expect(JSON.parse(fetched.content!)).toMatchObject({ title: 'Test page', text: 'Hello World' });
  const html = await tasks.run(sid, 'fetch-html', { action: 'fetch', tab: taskId, format: 'html', maxChars: 256 });
  expect(html.content).toContain('<h1>Hello</h1>');
  const markdown = await tasks.run(sid, 'fetch-md', { action: 'fetch', tab: taskId, format: 'markdown' });
  expect(markdown.content).toContain('Hello');
  expect(steps.at(-1)?.action).toBe('content');

  const fetchedUrl = await tasks.run(sid, 'fetch-url', {
    action: 'fetch',
    tab: taskId,
    url: 'http://127.0.0.1:4188/remote',
    format: 'text',
  });
  expect(fetchedUrl).toMatchObject({ format: 'text', title: 'Fetched', url: 'http://127.0.0.1:4188/remote' });
  expect(guest.session.fetch).toHaveBeenCalledWith('http://127.0.0.1:4188/remote');

  await tasks.run(sid, 'close-private', { action: 'closeTab', tab: taskId, privateMode: true });
  expect(tasks.view(sid)!.tabs.every((tab) => !tab.privateMode)).toBe(true);
  await tasks.run(sid, 'close-one', { action: 'closeTab', tab: taskId, tabId });
  expect(tasks.view(sid)!.tabs).toHaveLength(1);
  await tasks.run(sid, 'reset', { action: 'reset', tab: taskId });
  expect(tasks.view(sid)).toBeNull();
});

it('handles dialogs and WebMCP website tools through the guest debugger', async () => {
  let listener: ((event: unknown, method: string, params: Record<string, unknown>) => void) | undefined;
  const sendCommand = vi.fn<(method: string, params?: Record<string, unknown>) => Promise<unknown>>(async (method) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame-1' } } };
    if (method === 'WebMCP.enable') {
      queueMicrotask(() =>
        listener?.(null, 'WebMCP.toolsAdded', {
          tools: [
            {
              toolId: 'tool-1',
              name: 'search',
              description: 'Search the site',
              inputSchema: { type: 'object' },
              frameId: 'frame-1',
            },
          ],
        }),
      );
    }
    if (method === 'WebMCP.invokeTool') return { result: 'found it' };
    return {};
  });
  const debuggerApi = {
    attach: vi.fn<(version: string) => void>(),
    on: vi.fn<(event: string, next: typeof listener) => void>((_event, next) => {
      listener = next ?? undefined;
    }),
    sendCommand,
  };
  const { tasks, taskId, ref } = await active({ debugger: debuggerApi });
  const tools = await tasks.run(sid, 'tools', { action: 'listWebTools', tab: taskId });
  expect(tools).toMatchObject({
    capability: 'supported',
    tools: [{ toolId: 'tool-1', name: 'search', description: 'Search the site' }],
  });
  await expect(
    tasks.run(sid, 'call-tool', { action: 'callWebTool', tab: taskId, toolId: 'tool-1', args: { q: 'x' } }),
  ).resolves.toMatchObject({ result: 'found it' });
  expect(sendCommand).toHaveBeenCalledWith('WebMCP.invokeTool', {
    toolId: 'tool-1',
    frameId: 'frame-1',
    input: { q: 'x' },
  });
  await expect(tasks.run(sid, 'call-stale', { action: 'callWebTool', tab: taskId, toolId: 'missing' })).rejects.toThrow(
    'stale_web_tool',
  );

  listener?.(null, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue?' });
  await expect(tasks.run(sid, 'blocked', { action: 'snapshot', tab: taskId })).rejects.toThrow(/page dialog is open/);
  await expect(tasks.run(sid, 'dialog', { action: 'handleDialog', tab: taskId, accept: true })).resolves.toMatchObject({
    message: 'Dialog accepted.',
  });
  expect(sendCommand).toHaveBeenCalledWith('Page.handleJavaScriptDialog', { accept: true });
  await expect(tasks.run(sid, 'snap-after', { action: 'snapshot', tab: taskId })).resolves.toHaveProperty('page');
  expect(ref).toMatch(/:1$/);
});
