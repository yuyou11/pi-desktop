// Main process: windows, settings, projects and the IPC surface. Every pi
// session lives in the agent host (a utilityProcess); session calls are
// forwarded to it unchanged and its events are relayed to the windows.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MenuItemConstructorOptions, WebContents } from 'electron';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  protocol,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import {
  HOST_CHANNELS,
  MAIN_CHANNELS,
  sideWindowKey,
  type ApiArgs,
  type ApiResult,
  type AttachmentSource,
  type BootPayload,
  type DesktopPluginInfo,
  type HostEvent,
  type Project,
  type PushChannel,
  type PushEvents,
  type Settings,
  type SettingsPayload,
  type WindowControlAction,
  type WindowTarget,
  type WorktreeInfo,
  PALETTE_BG,
  PALETTE_THEME,
  CONTENT_FONT_SIZE_DEFAULT,
  CONTENT_FONT_SIZE_MAX,
  CONTENT_FONT_SIZE_MIN,
  UI_FONT_SIZE_DEFAULT,
  UI_FONT_SIZE_MAX,
  UI_FONT_SIZE_MIN,
} from '@shared/protocol';
import { DEFAULT_PET_ID } from '@shared/pets';
import { normalizeHiddenModels } from '@shared/model-visibility';
import { normalizeSettings } from '@shared/settings';
import { normalizePrBar } from '@shared/pr-bar-settings';
import { normalizeShortcuts } from '@shared/shortcuts';
import {
  ARTIFACT_ENTRY,
  ARTIFACT_ID_PATTERN,
  ARTIFACT_PREVIEW_PARTITION,
  ARTIFACT_PREVIEW_SCHEME,
  ARTIFACT_SITE_DIR,
  artifactPreviewId,
  ARTIFACT_THUMBNAIL,
  artifactThumbnailName,
} from '@shared/artifacts';
import {
  isRemotePort,
  isTerminalMethod,
  isTransferMethod,
  normalizeRemoteUrl,
  REMOTE_DEFAULT_PORT,
  REMOTE_PORT_RANGE,
  REMOTE_TERMINAL_METHODS,
  REMOTE_WORKSPACE_METHODS,
  type RemoteActive,
  type RemoteTerminalMethod,
  type RemoteConnection,
  type RemoteConnectionDraft,
  type RemoteConnectionInfo,
  type RemoteServeSettings,
  type RemoteServeState,
  type RemoteWorkspaceMethod,
} from '@shared/remote';
import { childEnv } from '../agent/env';
import { listPets, removePet, savePet } from '../agent/pets';
import { ArtifactService } from '../agent/artifacts';
import { ObjectStorage } from '../agent/storage';
import {
  appDataDir,
  appDemoDir,
  appExtensionsDir,
  appPetsDir,
  appArtifactsDir,
  appRemoteArtifactsDir,
  defaultWorktreeDir,
  expandHome,
  piAgentDir,
  worktreeDir,
} from '../agent/app-paths';
import { readWorkspaceFile, resolveInside } from '../agent/files';
import { WORKSPACE_WEB_PARTITION, workspaceHttpUrl } from '@shared/workspace-web';
import { localPath } from '../agent/local-path';
import { RemoteClient, pingRemote } from '../agent/remote/client';
import { Tunnel } from '../agent/remote/tunnel';
import { newRemoteToken, remoteUrls, RemoteServer } from '../agent/remote/server';
import { browse, ProjectBook } from '../agent/remote/workspace';
import { resolveLocale } from '@shared/i18n';
import { setActiveLocale, tr } from '@shared/i18n/runtime';
import { Store } from '../agent/store';
import { AgentClient } from './agent-client';
import { BrowserTasks } from './browser-task';
import { BROWSER_TASK_PARTITION, browserTaskUrl } from '@shared/browser-task';
import { serveArtifactPreview } from './artifact-preview';
import { serveMinutesAudio } from './minutes-audio';
import { MINUTES_AUDIO_SCHEME, MINUTES_RECORDING_ID } from '@shared/minutes';
import { migrateLegacyKeys } from './agent-auth';
import { clipboardAttachments, type ClipboardItemLike } from './clipboard';
import { openIn, openTargets, openWithSystem } from './open-in';
import { uploadAttachments } from './remote-upload';
import { Terminals, terminalShells } from './terminal';
import { PluginServer, PLUGIN_SCHEME } from './plugins';
import { checkForUpdate, downloadInstaller } from './updater';
import { configureWindowsAppId } from './windows-app-id';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '../preload/index.js');
const RENDERER = path.join(here, '../renderer');
const DEV_URL = process.env.ELECTRON_RENDERER_URL;
// A packaged app carries resources/icon.png (extraResources); an unpackaged one would show Electron's.
// Tests load this module without Electron's resourcesPath, so keep that case icon-less rather than fail.
const WINDOW_ICON = !app.isPackaged
  ? path.join(here, '../../build/icon-win.png')
  : process.resourcesPath
    ? path.join(process.resourcesPath, 'icon.png')
    : undefined;

app.setName('Pi Desktop');
configureWindowsAppId(app, process.platform);
// The offline demo (scripted model + sample workspaces) is a dev / test aid: packaged builds never enable it.
const DEMO_ALLOWED = !app.isPackaged;
const DEMO = DEMO_ALLOWED && process.argv.includes('--demo');
const isMac = process.platform === 'darwin';
// A plugin page needs a real origin of its own (relative assets, a CSP that means something), so the
// scheme has to be privileged before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  {
    scheme: ARTIFACT_PREVIEW_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: MINUTES_AUDIO_SCHEME,
    privileges: { standard: true, secure: true, stream: true },
  },
]);
/** Serves plugin pages and relays their calls; main never runs plugin code itself. */
const pluginServer = new PluginServer({
  call: (plugin, method, args) => agent.call('host:pluginCall', plugin, method, args),
});
const isWin = process.platform === 'win32';
let win: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
let tray: Tray | null = null;
/** Set once the app is really quitting: a close then goes through instead of hiding to the tray. */
let quitting = false;
const browserTasks = new BrowserTasks(
  () => routeHostEvent({ type: 'changed', resource: 'browserTasks' }),
  () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && !activeRemote,
);
let store: Store;
let agent: AgentClient;
/** The worktree the user just picked, until they say whether it is a session or a project of its own. */
let pendingWorktree: WorktreeInfo | null = null;

// ------------------------------------------------------------ projects and folders

let book: ProjectBook;
const projects = () => book.projects();
// Serialize project edits with agent memory writes on the host that owns the workspace.
const workspace = <K extends RemoteWorkspaceMethod>(method: K, ...args: ApiArgs<K>) =>
  agent.call<ApiResult<K>>('host:workspace', method, args);
const addProject = (dir: string) => workspace('projects:addPath', dir);
/** Work folders the user has worked in, most recent first. */
const workFolders = () => book.workFolders();

const demoSource = (name: string) => path.join(app.getAppPath(), 'demo', name);
/** Pi Desktop's own data folder; Electron's profile stays at the platform default. */
const dataDir = () => appDataDir();
function ensureDemoWork() {
  const dest = path.join(appDemoDir(dataDir()), 'work-workspace');
  if (!fs.existsSync(dest)) fs.cpSync(demoSource('work-workspace'), dest, { recursive: true });
  return book.addWorkFolder(dest);
}
/** Copy the bundled demo project into the app data folder and make it a git repo. */
function ensureDemoProject() {
  const dest = path.join(appDemoDir(dataDir()), 'todo-app');
  if (!fs.existsSync(dest)) {
    fs.cpSync(demoSource('todo-app'), dest, { recursive: true });
    try {
      const g = (...a: string[]) => execFileSync('git', a, { cwd: dest, env: childEnv(), stdio: 'ignore' });
      g('init', '-q', '-b', 'main');
      g('add', '-A');
      g('-c', 'user.name=Pi Desktop', '-c', 'user.email=demo@pi.desktop', 'commit', '-qm', 'Initial commit');
    } catch {} // git is optional: diffs simply stay empty without it
  }
  return book.addProject(dest);
}

// ------------------------------------------------------------ settings

// Preferences live in one place so every window reads the same values.
function settingsValue(): Settings {
  const settings = normalizeSettings(store.get<Partial<Settings>>('settings', {}));
  settings.shortcuts = normalizeShortcuts(settings.shortcuts);
  settings.prBar = normalizePrBar(settings.prBar);
  // A hand-edited file or an old version may carry anything here; only `provider/model` strings count.
  settings.hiddenModels = normalizeHiddenModels(settings.hiddenModels);
  const rawFontSize = settings.fontSize;
  settings.fontSize =
    typeof rawFontSize === 'number' && Number.isFinite(rawFontSize)
      ? Math.min(UI_FONT_SIZE_MAX, Math.max(UI_FONT_SIZE_MIN, Math.round(rawFontSize)))
      : UI_FONT_SIZE_DEFAULT;
  const rawContentFontSize = settings.contentFontSize;
  settings.contentFontSize =
    typeof rawContentFontSize === 'number' && Number.isFinite(rawContentFontSize)
      ? Math.min(CONTENT_FONT_SIZE_MAX, Math.max(CONTENT_FONT_SIZE_MIN, Math.round(rawContentFontSize)))
      : CONTENT_FONT_SIZE_DEFAULT;
  return settings;
}
/** The language the app runs in: the setting, or the OS language when it follows the system. */
function currentLocale() {
  return resolveLocale(settingsValue().language, app.getLocale());
}
function settingsPayload(): SettingsPayload {
  const s = settingsValue();
  const resolvedTheme =
    s.theme === 'light' || s.theme === 'dark' ? s.theme : nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return { ...s, resolvedTheme, locale: currentLocale(), pets: listPets(appPetsDir(dataDir())) };
}
function broadcast<K extends PushChannel>(channel: K, payload: PushEvents[K]) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
}
/** Terminal output is high-frequency and only the main window renders it. */
function sendToMainWindow<K extends PushChannel>(channel: K, payload: PushEvents[K]) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}
const terminals = new Terminals({
  data: (id, data) => sendToMainWindow('terminal:data', { id, data }),
  exit: (id, code) => sendToMainWindow('terminal:exit', { id, code }),
});
/** A worktree root must be one absolute local folder; null/empty restores the default. */
function normalizeWorktreeDir(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const abs = localPath(expandHome(raw));
  fs.mkdirSync(abs, { recursive: true });
  return abs;
}
/** Tell every window the set of custom pets changed (the Settings page, the model's tools and hand edits all land here). */
function petsChanged() {
  const payload = settingsPayload();
  broadcast('settings:changed', payload);
  return payload;
}
const PET_WATCH_DEBOUNCE_MS = 200;
const SETTINGS_WATCH_DEBOUNCE_MS = 200;
/** The model's tools write pet files from the agent host; this is how the windows hear about them. */
function watchPets() {
  const dir = appPetsDir(dataDir());
  try {
    fs.mkdirSync(dir, { recursive: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    fs.watch(dir, () => {
      clearTimeout(timer);
      timer = setTimeout(petsChanged, PET_WATCH_DEBOUNCE_MS);
    }).on('error', () => {});
  } catch (err) {
    console.error('[main] cannot watch the pets folder:', err);
  }
}
function saveSettings(patch: ApiArgs<'settings:set'>[0]) {
  const current = settingsValue();
  const { prBar, ...clean } = patch;
  if ('worktreeDir' in patch) clean.worktreeDir = normalizeWorktreeDir(patch.worktreeDir);
  if ('shortcuts' in patch) clean.shortcuts = normalizeShortcuts(patch.shortcuts);
  if ('hiddenModels' in patch) clean.hiddenModels = normalizeHiddenModels(patch.hiddenModels);
  store.set('settings', { ...current, ...clean, prBar: normalizePrBar({ ...current.prBar, ...prBar }) });
  return applySettings();
}
/** Make the stored settings take effect and tell every window; also runs when the agent host edits them for the model. */
function applySettings() {
  const next = settingsValue();
  const locale = currentLocale();
  setActiveLocale(locale);
  // The tray menu is native chrome built from messages: it follows a language change with the rest.
  refreshTrayMenu();
  if (agent) {
    void agent.call('host:locale', locale).catch(() => {});
    void agent.call('host:prBarChanged').catch(() => {});
  }
  // Native chrome (title bar, menus, dialogs) follows the app's appearance.
  nativeTheme.themeSource = next.theme === 'light' || next.theme === 'dark' ? next.theme : 'system';
  applyThemeToWindows();
  const payload = settingsPayload();
  broadcast('settings:changed', payload);
  return payload;
}
const SETTINGS_FILE = 'settings.json';
function watchSettings() {
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The folder, not the file: the store replaces the file on every write, which ends a file watch.
    fs.watch(dataDir(), (_event, name) => {
      if (name !== SETTINGS_FILE) return;
      clearTimeout(timer);
      timer = setTimeout(applySettings, SETTINGS_WATCH_DEBOUNCE_MS);
    }).on('error', () => {});
  } catch (err) {
    console.error('[main] cannot watch the settings file:', err);
  }
}

// ------------------------------------------------------------ windows

const bgColor = (dark: boolean) => PALETTE_BG[settingsValue().palette][dark ? 'dark' : 'light'];
const isDark = () => settingsPayload().resolvedTheme === 'dark';

function load(w: BrowserWindow, page: 'index' | 'settings' | 'diagram' | 'side', hash?: string) {
  if (DEV_URL) void w.loadURL(`${DEV_URL}/${page}.html${hash ? `#${hash}` : ''}`);
  else void w.loadFile(path.join(RENDERER, `${page}.html`), hash ? { hash } : undefined);
}
type WindowOpenDisposition = 'default' | 'foreground-tab' | 'background-tab' | 'new-window' | 'other';

function harden(
  w: BrowserWindow,
  onWindowOpen?: (details: { url: string; disposition: WindowOpenDisposition }) => boolean,
) {
  w.webContents.on('will-attach-webview', (_event, webPreferences) => {
    // The preview accepts arbitrary pages, so never let a page supply a preload with app access.
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
  });
  w.webContents.setWindowOpenHandler((details) => {
    if (onWindowOpen?.(details)) return { action: 'deny' };
    const { url } = details;
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (!DEV_URL || !url.startsWith(DEV_URL)) e.preventDefault();
  });
  // Electron shows no right-click menu of its own. Pages that draw one (the sidebar, the file tree) stop the event first.
  w.webContents.on('context-menu', (_e, p) => {
    const flags = p.editFlags;
    const copy = { role: 'copy', label: tr('main.copy') } as const;
    const template: MenuItemConstructorOptions[] = p.isEditable
      ? [
          { role: 'cut', label: tr('main.cut'), enabled: flags.canCut },
          { ...copy, enabled: flags.canCopy },
          { role: 'paste', label: tr('main.paste'), enabled: flags.canPaste },
          { type: 'separator' },
          { role: 'selectAll', label: tr('main.selectAll'), enabled: flags.canSelectAll },
        ]
      : p.selectionText.trim()
        ? [copy]
        : [];
    if (template.length) Menu.buildFromTemplate(template).popup({ window: w });
  });
}

interface WindowState {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

/** Center a child window over the main window, kept inside that display's work area. */
function centeredOnOwner(width: number, height: number): { x: number; y: number } | null {
  if (!win || win.isDestroyed()) return null;
  const owner = win.getBounds();
  const area = screen.getDisplayMatching(owner).workArea;
  const x = Math.round(owner.x + (owner.width - width) / 2);
  const y = Math.round(owner.y + (owner.height - height) / 2);
  return {
    x: Math.max(area.x, Math.min(x, area.x + Math.max(0, area.width - width))),
    y: Math.max(area.y, Math.min(y, area.y + Math.max(0, area.height - height))),
  };
}

/** The last size and position, if that spot is still on a connected display. */
function savedWindowState(): WindowState | null {
  const s = store.get<WindowState | null>('windowState', null);
  if (!s || ![s.x, s.y, s.width, s.height].every(Number.isFinite)) return null;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return s.x < a.x + a.width - 80 && s.x + s.width > a.x + 80 && s.y >= a.y - 20 && s.y < a.y + a.height - 80;
  });
  return visible ? s : null;
}
function trackWindowState(w: BrowserWindow) {
  let timer: NodeJS.Timeout | undefined;
  const save = () => {
    if (w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
    const maximized = w.isMaximized();
    // While maximized, keep the normal bounds so un-maximizing returns to them.
    const prev = store.get<WindowState | null>('windowState', null);
    const b = maximized && prev ? prev : w.getBounds();
    store.set('windowState', { x: b.x, y: b.y, width: b.width, height: b.height, maximized });
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  w.on('resize', later);
  w.on('move', later);
  w.on('maximize', later);
  w.on('unmaximize', later);
  w.on('close', () => {
    clearTimeout(timer);
    save();
  });
}

function addBrowserEditMenu(owner: BrowserWindow, guest: WebContents) {
  // The shell's edit menu doesn't receive events from embedded pages.
  guest.on('context-menu', (_event, { editFlags, isEditable }) => {
    if (owner.isDestroyed()) return;
    const run = (action: 'cut' | 'copy' | 'paste' | 'selectAll') => () => {
      if (!guest.isDestroyed()) guest[action]();
    };
    const copy = { label: tr('main.copy'), enabled: editFlags.canCopy, click: run('copy') };
    const template: MenuItemConstructorOptions[] = isEditable
      ? [
          { label: tr('main.cut'), enabled: editFlags.canCut, click: run('cut') },
          copy,
          { label: tr('main.paste'), enabled: editFlags.canPaste, click: run('paste') },
          { type: 'separator' },
          { label: tr('main.selectAll'), enabled: editFlags.canSelectAll, click: run('selectAll') },
        ]
      : editFlags.canCopy
        ? [copy]
        : [];
    if (template.length) Menu.buildFromTemplate(template).popup({ window: owner });
  });
}

function connectWorkspaceGuestInput(owner: BrowserWindow, guest: WebContents, partition: string) {
  addBrowserEditMenu(owner, guest);
  // On Windows a mouse click can reach the guest while keyboard focus stays in the embedder.
  if (isWin)
    guest.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' && mouse.button === 'left' && owner.isFocused()) {
        owner.webContents.send('workspace-web:focus', partition);
      }
    });
}

function createWindow() {
  const dark = isDark();
  const saved = savedWindowState();
  win = new BrowserWindow({
    icon: WINDOW_ICON,
    width: saved?.width ?? 1440,
    height: saved?.height ?? 920,
    ...(saved ? { x: saved.x, y: saved.y } : {}),
    minWidth: 720,
    minHeight: 480,
    title: 'Pi Desktop',
    backgroundColor: bgColor(dark),
    // Frameless on Windows and Linux: both draw the caption buttons themselves (WindowControls).
    titleBarStyle: 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 18, y: 16 } } : {}),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  if (saved?.maximized) win.maximize();
  trackWindowState(win);
  // The close button (and Cmd/Ctrl+W/Alt+F4) hides the window; only the tray's Quit ends the app.
  win.on('close', (event) => {
    if (quitting) return;
    // With no tray to bring it back from, a hidden window would strand the app: let the close go through.
    if (!createTray()) return;
    event.preventDefault();
    win?.hide();
  });
  load(win, 'index');
  // The app's own windows are trusted local UI (microphone for minutes, fonts for Settings,
  // clipboard writes); keep Chromium's default grant for this session. Guest webviews below
  // get their own deny-by-default partitions.
  win.webContents.session?.setPermissionCheckHandler?.(() => true);
  win.webContents.session?.setPermissionRequestHandler?.((_wc, _permission, allow) => allow(true));
  harden(win, ({ url, disposition }) => {
    win?.webContents.send('preview:open', { partition: '', url, disposition });
    return true;
  });
  const pendingPreviewPartitions: string[] = [];
  const configuredTaskSessions = new WeakSet<Electron.Session>();
  const pendingTaskAttachments: {
    taskId: string;
    tabId: string;
    origin: string;
    partition: string;
    session: Electron.Session;
  }[] = [];
  const artifactGuests = new WeakMap<Electron.Session, { id: string; partition: string }>();
  const workspaceWebSessions = new WeakMap<Electron.Session, string>();
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const partition = params.partition ?? '';
    if (partition.startsWith(BROWSER_TASK_PARTITION)) {
      const opening = browserTasks.opening(partition, params.src);
      if (!opening || activeRemote) {
        event.preventDefault();
        return;
      }
      const isolated = session.fromPartition(partition);
      if (!configuredTaskSessions.has(isolated)) {
        configuredTaskSessions.add(isolated);
        isolated.setPermissionCheckHandler(() => false);
        isolated.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
        isolated.webRequest.onBeforeRequest((details, callback) =>
          callback({ cancel: browserTaskUrl(details.url)?.origin !== opening.origin }),
        );
        isolated.on('will-download', (request) => request.preventDefault());
      }
      Object.assign(webPreferences, {
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        safeDialogs: true,
      });
      pendingTaskAttachments.push({
        taskId: opening.taskId,
        tabId: opening.tabId,
        origin: opening.origin,
        partition,
        session: isolated,
      });
      return;
    }
    if (partition.startsWith(ARTIFACT_PREVIEW_PARTITION)) {
      const id = artifactPreviewId(params.src);
      if (!id) {
        event.preventDefault();
        return;
      }
      const isolated = session.fromPartition(partition);
      if (artifactGuests.has(isolated)) {
        event.preventDefault();
        return;
      }
      const root = artifactFolder(id)
        .then(({ root }) => path.join(root, ARTIFACT_SITE_DIR))
        .catch(() => '');
      artifactGuests.set(isolated, { id, partition });
      isolated.setPermissionCheckHandler(() => false);
      isolated.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
      isolated.protocol.handle(ARTIFACT_PREVIEW_SCHEME, (request) => serveArtifactPreview(request, id, root));
      Object.assign(webPreferences, {
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        safeDialogs: true,
      });
      return;
    }
    if (partition.startsWith(WORKSPACE_WEB_PARTITION)) {
      if (!workspaceHttpUrl(params.src)) {
        event.preventDefault();
        return;
      }
      delete webPreferences.preload;
      Object.assign(webPreferences, {
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
      });
      const guestSession = session.fromPartition(partition);
      workspaceWebSessions.set(guestSession, partition);
      guestSession.setPermissionCheckHandler(() => false);
      guestSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
    }
    pendingPreviewPartitions.push(partition);
  });
  win.webContents.on('did-attach-webview', (_event, guest) => {
    const isolated = guest.session;
    const taskIndex = pendingTaskAttachments.findIndex((entry) => entry.session === isolated);
    if (taskIndex >= 0) {
      const [task] = pendingTaskAttachments.splice(taskIndex, 1);
      if (win) connectWorkspaceGuestInput(win, guest, task.partition);
      const keepInOrigin = (event: { url: string; preventDefault(): void }) => {
        if (browserTaskUrl(event.url)?.origin !== task.origin) event.preventDefault();
      };
      guest.on('will-frame-navigate', keepInOrigin);
      guest.on('will-redirect', keepInOrigin);
      guest.setWindowOpenHandler(() => ({ action: 'deny' }));
      if (!browserTasks.attach(task.taskId, task.tabId, guest)) guest.close({ waitForBeforeUnload: false });
      return;
    }
    const artifact = artifactGuests.get(isolated);
    if (artifact) {
      if (win) connectWorkspaceGuestInput(win, guest, artifact.partition);
      guest.setWindowOpenHandler(() => ({ action: 'deny' }));
      const keepInArtifact = (event: { url: string; preventDefault(): void }) => {
        if (artifactPreviewId(event.url) !== artifact.id) event.preventDefault();
      };
      guest.on('will-frame-navigate', keepInArtifact);
      guest.on('will-redirect', keepInArtifact);
      guest.once('destroyed', () => {
        isolated.protocol.unhandle(ARTIFACT_PREVIEW_SCHEME);
        artifactGuests.delete(isolated);
      });
      return;
    }
    const partition = pendingPreviewPartitions.shift() ?? '';
    const workspacePartition = workspaceWebSessions.get(guest.session);
    if (workspacePartition) {
      if (win) connectWorkspaceGuestInput(win, guest, workspacePartition);
      guest.on('will-frame-navigate', (event) => {
        if (event.isMainFrame && !workspaceHttpUrl(event.url)) event.preventDefault();
      });
      guest.on('will-redirect', (event) => {
        if (event.isMainFrame && !workspaceHttpUrl(event.url)) event.preventDefault();
      });
      // Route links to the existing workspace, never a new Electron window. Do not replay a form POST as a GET.
      guest.setWindowOpenHandler(({ url, disposition, postBody }) => {
        const target = !postBody && workspaceHttpUrl(url);
        if (target) win?.webContents.send('preview:open', { partition: workspacePartition, url: target, disposition });
        return { action: 'deny' };
      });
    } else {
      guest.setWindowOpenHandler(({ url, disposition }) => {
        win?.webContents.send('preview:open', { partition, url, disposition });
        return { action: 'deny' };
      });
    }
  });
  win.on('closed', () => {
    win = null;
    browserTasks.clear();
    browserTasks.select(null);
    // Secondary windows (settings, pet, popouts) are meaningless without the main window.
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.close();
  });
}

function createSettingsWindow(section?: string) {
  const dark = isDark();
  const width = 960;
  const height = 720;
  const position = centeredOnOwner(width, height) ?? {};
  settingsWin = new BrowserWindow({
    icon: WINDOW_ICON,
    width,
    height,
    ...position,
    minWidth: 720,
    minHeight: 520,
    title: tr('settings.title'),
    backgroundColor: bgColor(dark),
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 16, y: 18 } } : {}),
    show: false,
    maximizable: false,
    fullscreenable: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  load(settingsWin, 'settings', section);
  settingsWin.once('ready-to-show', () => settingsWin?.show());
  harden(settingsWin);
  settingsWin.on('closed', () => {
    settingsWin = null;
    // A browser/device login outlives the window otherwise; the flow needs an answer that can no longer arrive.
    void agent?.call('host:cancelLogins').catch(() => {});
  });
}

/** Show the existing settings window instead of stacking duplicates. */
function openSettings(section?: string) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (section) settingsWin.webContents.send('settings:section', section);
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  createSettingsWindow(section);
}

/** SVGs waiting for (or shown in) a diagram window, keyed by the token in its URL. */
const diagrams = new Map<string, string>();

/** A diagram opens in a window of its own, so it can be moved aside, resized and zoomed freely. */
function openDiagram(svg: string) {
  if (typeof svg !== 'string' || !svg.includes('<svg')) return;
  const token = randomUUID();
  diagrams.set(token, svg);
  const w = new BrowserWindow({
    icon: WINDOW_ICON,
    width: 1100,
    height: 760,
    minWidth: 480,
    minHeight: 360,
    title: tr('app.diagram'),
    backgroundColor: bgColor(isDark()),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  load(w, 'diagram', token);
  w.once('ready-to-show', () => w.show());
  harden(w);
  w.on('closed', () => diagrams.delete(token));
}

/** Artifact previews, by artifact id: one window each, reloaded when the artifact is opened again. */
const artifactWindows = new Map<string, BrowserWindow>();

/**
 * An artifact is arbitrary HTML the model wrote, so it opens in a plain sandboxed window: no preload (nothing of
 * this app is reachable from it), no Node, and it may only show its own files. Links to the web open in the browser.
 */
async function openArtifact(id: string) {
  if (!ARTIFACT_ID_PATTERN.test(id)) return;
  const { root } = await artifactFolder(id);
  const dir = path.join(root, ARTIFACT_SITE_DIR);
  const entry = path.join(dir, ARTIFACT_ENTRY);
  if (!fs.existsSync(entry)) throw new Error(tr('remote.artifact.none'));
  const existing = artifactWindows.get(root);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    void existing.loadFile(entry);
    return;
  }
  const w = new BrowserWindow({
    icon: WINDOW_ICON,
    width: 1100,
    height: 780,
    minWidth: 360,
    minHeight: 280,
    title: tr('app.artifact'),
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'artifact-preview' },
  });
  const inside = (url: string) => {
    try {
      const target = fileURLToPath(url);
      return target === dir || target.startsWith(dir + path.sep);
    } catch {
      return false;
    }
  };
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (inside(url)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  // Only the font list (settings font picker) is ever granted.
  w.webContents.session.setPermissionRequestHandler((_wc, permission, allow) =>
    allow((permission as string) === 'local-fonts'),
  );
  w.webContents.on('page-title-updated', (_e, title) => {
    if (title.trim()) w.setTitle(title);
  });
  void w.loadFile(entry);
  w.once('ready-to-show', () => w.show());
  w.on('closed', () => artifactWindows.delete(root));
  artifactWindows.set(root, w);
}

/**
 * Where an artifact's files are on this machine, and which version they are. A remote host's artifact is
 * fetched into a folder of its own first, so the preview window and the thumbnail work the same for both.
 */
async function artifactFolder(id: string): Promise<{ root: string; version: number }> {
  if (!activeRemote) {
    const meta = new ArtifactService(dataDir(), new ObjectStorage(dataDir())).find(id);
    return { root: path.join(appArtifactsDir(dataDir()), id), version: meta?.version ?? 0 };
  }
  const root = path.join(appRemoteArtifactsDir(dataDir()), activeRemote.info.id, id);
  const versionFile = path.join(root, '.version');
  let have = -1;
  try {
    have = Number(fs.readFileSync(versionFile, 'utf8'));
  } catch {
    // Never fetched.
  }
  if (!fs.existsSync(path.join(root, ARTIFACT_SITE_DIR, ARTIFACT_ENTRY))) have = -1;
  const site = await activeRemote.client.call('artifacts:site', id, have);
  if (!site) throw new Error(tr('remote.artifact.none'));
  if (site.files) {
    const dir = path.join(root, ARTIFACT_SITE_DIR);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const file of site.files) {
      const target = resolveInside(dir, file.rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(file.data, 'base64'));
    }
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(versionFile, String(site.version));
  }
  return { root, version: site.version };
}

/** One screenshot at a time: each one is a whole hidden page, and a grid of cards asks for many at once. */
let thumbnailQueue: Promise<unknown> = Promise.resolve();
const thumbnailRuns = new Map<string, Promise<string | null>>();

/** The artifact's page rendered offscreen once per version and kept as a small JPEG next to it. */
async function artifactThumbnail(id: string): Promise<string | null> {
  if (!ARTIFACT_ID_PATTERN.test(id)) return null;
  try {
    const { root, version } = await artifactFolder(id);
    return version ? await renderThumbnail(root, version) : null;
  } catch {
    return null;
  }
}

function renderThumbnail(root: string, version: number): Promise<string | null> {
  const file = path.join(root, artifactThumbnailName(version));
  const asUrl = (buf: Buffer) => `data:image/jpeg;base64,${buf.toString('base64')}`;
  try {
    return Promise.resolve(asUrl(fs.readFileSync(file)));
  } catch {
    // Not captured yet.
  }
  const key = `${root}:${version}`;
  const running = thumbnailRuns.get(key);
  if (running) return running;
  const run = thumbnailQueue.then(async () => {
    const entry = path.join(root, ARTIFACT_SITE_DIR, ARTIFACT_ENTRY);
    const { width, height, scaledWidth, quality, settleMs, timeoutMs } = ARTIFACT_THUMBNAIL;
    const w = new BrowserWindow({
      icon: WINDOW_ICON,
      width,
      height,
      show: false,
      backgroundColor: '#ffffff',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        partition: 'artifact-preview',
        backgroundThrottling: false,
      },
    });
    try {
      w.webContents.setAudioMuted(true);
      w.webContents.session.setPermissionRequestHandler((_wc, _permission, deny) => deny(false));
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await Promise.race([
        w.loadFile(entry).then(() => new Promise((r) => setTimeout(r, settleMs))),
        new Promise((_, reject) => setTimeout(() => reject(new Error('thumbnail timed out')), timeoutMs)),
      ]);
      const image = (await w.webContents.capturePage()).resize({ width: scaledWidth, quality: 'good' });
      const jpeg = image.toJPEG(quality);
      // Older versions' shots are of no use any more.
      for (const old of fs.readdirSync(path.dirname(file)))
        if (/^thumbnail-\d+\.jpg$/.test(old)) fs.rmSync(path.join(path.dirname(file), old), { force: true });
      fs.writeFileSync(file, jpeg);
      return asUrl(jpeg);
    } catch (err) {
      console.error('[main] artifact thumbnail failed:', err);
      return null;
    } finally {
      if (!w.isDestroyed()) w.destroy();
      thumbnailRuns.delete(key);
    }
  });
  thumbnailQueue = run;
  thumbnailRuns.set(key, run);
  return run;
}

/** Each popped-out side chat has its own window. */
const sideWindows = new Map<string, { sessionId: string; chatId: string; w: BrowserWindow }>();
const dockingSide = new Set<string>();

/** A side chat opens beside the app as its own window; the window shows the same host-held thread as the embedded panel. */
function openSide(sessionId: string, chatId: string) {
  if (!/^[\w-]+$/.test(sessionId) || !/^[\w-]+$/.test(chatId)) return;
  const key = sideWindowKey(sessionId, chatId);
  const existing = sideWindows.get(key)?.w;
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }
  const w = new BrowserWindow({
    icon: WINDOW_ICON,
    width: 440,
    height: 600,
    minWidth: 320,
    minHeight: 320,
    title: tr('side.title'),
    backgroundColor: bgColor(isDark()),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  sideWindows.set(key, { sessionId, chatId, w });
  load(w, 'side', key);
  w.once('ready-to-show', () => w.show());
  harden(w);
  w.on('closed', () => {
    sideWindows.delete(key);
    broadcast('side:window', { sessionId, chatId, pinned: false, open: false, docked: dockingSide.delete(key) });
  });
  broadcast('side:window', { sessionId, chatId, pinned: false, open: true });
}

/**
 * Each window hears only the host events it renders: the main window gets the
 * session stream, side windows get their own session's side chats, and the
 * settings window gets auth prompts plus resource changes.
 */
function routeHostEvent(event: HostEvent) {
  const send = (w: BrowserWindow | null | undefined) => {
    if (w && !w.isDestroyed()) w.webContents.send('host:event', event);
  };
  if (event.type === 'changed') {
    send(win);
    send(settingsWin);
    return;
  }
  if (event.type === 'auth_prompt' || event.type === 'auth_event') {
    send(settingsWin);
    return;
  }
  if (event.type === 'host_exit') {
    send(win);
    for (const { w } of sideWindows.values()) send(w);
    return;
  }
  if (event.type === 'side') {
    send(win);
    for (const entry of sideWindows.values()) if (entry.sessionId === event.sessionId) send(entry.w);
    return;
  }
  if (event.type === 'localModel') {
    send(settingsWin);
    return;
  }
  if (event.type === 'knowledge') {
    send(win);
    send(settingsWin);
    return;
  }
  if (event.type === 'chat_import') {
    send(win);
    send(settingsWin);
    return;
  }
  send(win);
}

function applyThemeToWindows() {
  const dark = isDark();
  for (const w of [win, settingsWin, ...[...sideWindows.values()].map(({ w }) => w)]) {
    if (!w || w.isDestroyed()) continue;
    w.setBackgroundColor(bgColor(dark));
  }
}

// ------------------------------------------------------------ remote access

const REMOTE_CONNECTIONS_KEY = 'remoteConnections';
const REMOTE_SERVE_KEY = 'remoteServe';

/** The remote host every window is currently showing; null while they show this machine. */
interface ActiveRemote {
  client: RemoteClient;
  info: RemoteActive;
}
let activeRemote: ActiveRemote | null = null;

const connections = () => store.get<RemoteConnection[]>(REMOTE_CONNECTIONS_KEY, []);
const connectionInfos = (): RemoteConnectionInfo[] =>
  connections().map(({ token, ...rest }) => ({ ...rest, hasToken: !!token }));

/** Windows drop everything they show of the old host and boot again against the new one. */
function resetWindows() {
  terminals.closeAll();
  for (const { w } of sideWindows.values()) if (!w.isDestroyed()) w.close();
  for (const w of [win, settingsWin]) if (w && !w.isDestroyed()) w.webContents.reload();
}
function closeRemote() {
  activeRemote?.client.close();
  activeRemote = null;
}
async function connectRemote(id: string): Promise<RemoteActive> {
  const conn = connections().find((c) => c.id === id);
  if (!conn) throw new Error('This connection no longer exists.');
  const ping = await pingRemote(conn.url);
  const client: RemoteClient = new RemoteClient({
    url: conn.url,
    token: conn.token,
    onEvent: (event) => {
      if (activeRemote?.client !== client) return;
      // The remote's terminal output reaches the panels the way a local terminal's does.
      if (event.type === 'terminal_data') sendToMainWindow('terminal:data', { id: event.id, data: event.data });
      else if (event.type === 'terminal_exit') sendToMainWindow('terminal:exit', { id: event.id, code: event.code });
      else routeHostEvent(event);
    },
    onState: (state) => {
      if (activeRemote?.client !== client) return;
      activeRemote.info.state = state;
      routeHostEvent({ type: 'remote_link', state });
    },
  });
  await client.start();
  closeRemote();
  activeRemote = {
    client,
    info: { id: conn.id, name: conn.name, kind: ping.kind, host: ping.host, state: 'connected' },
  };
  resetWindows();
  return activeRemote.info;
}
function disconnectRemote() {
  if (!activeRemote) return;
  closeRemote();
  resetWindows();
}
function saveConnection(draft: RemoteConnectionDraft): RemoteConnectionInfo[] {
  const list = connections();
  const existing = draft.id ? list.find((c) => c.id === draft.id) : undefined;
  const token = draft.token?.trim() || existing?.token || '';
  if (!token) throw new Error('Enter the access token shown by the remote.');
  const url = normalizeRemoteUrl(draft.url);
  const entry: RemoteConnection = {
    id: existing?.id ?? randomUUID(),
    name: draft.name.trim() || new URL(url).host,
    url,
    token,
  };
  store.set(REMOTE_CONNECTIONS_KEY, existing ? list.map((c) => (c.id === entry.id ? entry : c)) : [...list, entry]);
  return connectionInfos();
}
function removeConnection(id: string): RemoteConnectionInfo[] {
  if (activeRemote?.info.id === id) disconnectRemote();
  store.set(
    REMOTE_CONNECTIONS_KEY,
    connections().filter((c) => c.id !== id),
  );
  return connectionInfos();
}

// What this machine offers to others.

let remoteServer: RemoteServer | null = null;
let remoteListening = false;
let remoteServeError: string | undefined;
const remoteTunnel = new Tunnel(childEnv());

function serveSettings(): RemoteServeSettings {
  const saved = store.get<Partial<RemoteServeSettings>>(REMOTE_SERVE_KEY, {});
  const settings: RemoteServeSettings = {
    enabled: saved.enabled === true,
    port: saved.port ?? REMOTE_DEFAULT_PORT,
    lan: saved.lan === true,
    tunnel: saved.tunnel === true,
    // The first read mints the token, so it is already there when the owner turns sharing on.
    token: saved.token || newRemoteToken(),
  };
  if (!saved.token) store.set(REMOTE_SERVE_KEY, settings);
  return settings;
}
function serveState(): RemoteServeState {
  const settings = serveSettings();
  const pluginDir = path.join(app.getAppPath(), 'plugin', 'pi-remote');
  return {
    ...settings,
    listening: remoteListening,
    error: remoteServeError,
    urls: [...(remoteTunnel.current.url ? [remoteTunnel.current.url] : []), ...remoteUrls(settings.port, settings.lan)],
    tunnelState: remoteTunnel.current.state,
    tunnelUrl: remoteTunnel.current.url,
    tunnelError: remoteTunnel.current.error,
    clients: remoteServer?.clients ?? 0,
    pluginDir: fs.existsSync(path.join(pluginDir, 'index.js')) ? pluginDir : null,
  };
}
/** Terminal tabs of remote clients: kept apart from this machine's own, and their output goes to the clients' event stream. */
const remoteTerminals = new Terminals({
  data: (id, data) => remoteServer?.publish({ type: 'terminal_data', id, data }),
  exit: (id, code) => remoteServer?.publish({ type: 'terminal_exit', id, code }),
});
async function remoteTerminalCall(method: RemoteTerminalMethod, args: unknown[]): Promise<unknown> {
  switch (method) {
    case 'terminal:list':
      return remoteTerminals.list(String(args[0]));
    case 'terminal:create':
      return remoteTerminals.create(String(args[0]), await sessionCwd(String(args[0])), settingsValue().terminalShell);
    case 'terminal:attach':
      return remoteTerminals.attach(String(args[0]));
    case 'terminal:text':
      return remoteTerminals.text(String(args[0]), Number(args[1]));
    case 'terminal:write':
      return remoteTerminals.write(String(args[0]), String(args[1]));
    case 'terminal:resize':
      return remoteTerminals.resize(String(args[0]), Number(args[1]), Number(args[2]));
    case 'terminal:close':
      return remoteTerminals.close(String(args[0]));
  }
}
/** What other machines may ask of this one: the agent host and the project lists. */
const serveBackend = {
  kind: 'desktop' as const,
  call: async (method: string, args: unknown[]) => {
    if (isTerminalMethod(method)) return remoteTerminalCall(method, args);
    if (isTransferMethod(method)) return agent.call('host:transfer', method, args);
    if ((REMOTE_WORKSPACE_METHODS as readonly string[]).includes(method))
      return agent.call('host:workspace', method, args);
    if (method === 'sessions:remove') remoteTerminals.closeSession(String(args[0]));
    return agent.call(method as Parameters<AgentClient['call']>[0], ...args);
  },
};
async function applyServe(): Promise<RemoteServeState> {
  remoteTunnel.stop();
  await remoteServer?.stop();
  remoteTerminals.closeAll();
  remoteServer = null;
  remoteListening = false;
  remoteServeError = undefined;
  const settings = serveSettings();
  if (settings.enabled) {
    const server = new RemoteServer({
      backend: serveBackend,
      token: settings.token,
      port: settings.port,
      lan: settings.lan,
    });
    remoteServer = server;
    try {
      await server.start();
      remoteListening = true;
      // The tunnel takes a few seconds to come up; the settings page polls for its address.
      if (settings.tunnel) void remoteTunnel.start(server.port);
    } catch (err) {
      remoteServer = null;
      remoteServeError =
        (err as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? `Port ${settings.port} is already in use.`
          : (err as Error).message;
    }
  }
  return serveState();
}
async function setServe(patch: Partial<RemoteServeSettings>) {
  const next = { ...serveSettings(), ...patch };
  if (!isRemotePort(next.port)) {
    throw new Error(`The port must be between ${REMOTE_PORT_RANGE.min} and ${REMOTE_PORT_RANGE.max}.`);
  }
  store.set(REMOTE_SERVE_KEY, next);
  return applyServe();
}

// ------------------------------------------------------------ IPC

/** Folders the app may open or reveal: its own data, pi's config, projects and Work folders. */
function knownRoot(target: string) {
  const abs = path.resolve(String(target || ''));
  const dir = dataDir();
  const roots = [
    dir,
    appExtensionsDir(dir),
    piAgentDir(),
    worktreeDir(dir, settingsValue().worktreeDir),
    defaultWorktreeDir(dir),
    ...projects().map((p) => p.path),
    ...workFolders().map((p) => p.path),
  ];
  if (!roots.some((r) => abs === path.resolve(r) || abs.startsWith(path.resolve(r) + path.sep)))
    throw new Error('Path outside the app folders');
  return abs;
}
async function pickFolder(title?: string) {
  const parent = BrowserWindow.getFocusedWindow() ?? win;
  const options: Electron.OpenDialogOptions = { title, properties: ['openDirectory', 'createDirectory'] };
  const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return r.canceled ? null : r.filePaths[0];
}
async function pickFiles(title?: string): Promise<string[]> {
  const parent = BrowserWindow.getFocusedWindow() ?? win;
  const options: Electron.OpenDialogOptions = { title, properties: ['openFile', 'multiSelections'] };
  const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return r.canceled ? [] : r.filePaths;
}
const importAttachments = (sources: AttachmentSource[]) =>
  activeRemote
    ? uploadAttachments(activeRemote.client, sources)
    : agent.call<ApiResult<'attachments:import'>>('host:importAttachments', sources);
const sessionCwd = async (id: string) => (await agent.call<{ cwd: string }>('host:meta', id)).cwd;

type MainHandlers = {
  [K in (typeof MAIN_CHANNELS)[number]]: (...args: ApiArgs<K>) => ApiResult<K> | Promise<ApiResult<K>>;
};

/** Notifications must stay referenced until dismissed, or their click handlers are collected. */
const live = new Set<Notification>();
function showMainWindow() {
  // Quit already hid the windows: bringing one back would only show it closing again.
  if (quitting) return;
  if (!win || win.isDestroyed()) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Quit hides every window up front, so the window is gone the moment Quit is clicked. */
function hideWindowsForQuit() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.hide();
}

/** The tray menu: closing the window only hides it, so this is also where the app really ends. */
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: tr('main.trayShow'), click: showMainWindow },
    { type: 'separator' },
    { label: tr('main.trayQuit'), click: () => app.quit() },
  ]);
}

/** The tray icon that keeps the app reachable while its window is hidden; null when the platform refuses one. */
function createTray(): Tray | null {
  if (tray && !tray.isDestroyed()) return tray;
  const source = WINDOW_ICON ? nativeImage.createFromPath(WINDOW_ICON) : nativeImage.createEmpty();
  // A tray slot is about 22px: hand the OS a small image instead of the 1024px app icon.
  const image = source.isEmpty() ? source : source.resize({ width: 22, height: 22, quality: 'best' });
  try {
    tray = new Tray(image);
  } catch (err) {
    console.error('[main] cannot create the tray icon:', err);
    tray = null;
    return null;
  }
  tray.setToolTip(app.name);
  tray.setContextMenu(trayMenu());
  // Linux and Windows put the menu behind the right button; a left click should bring the window back.
  tray.on('click', showMainWindow);
  return tray;
}

/** The labels follow the app's language; the icon itself is made once. */
function refreshTrayMenu() {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(trayMenu());
}

let installing = false;
/** Fetch the newest installer and hand over to it: Windows runs the setup and quits, macOS opens the dmg. */
async function installUpdate() {
  if (installing) return;
  installing = true;
  try {
    const { available } = await checkForUpdate(app.getVersion(), net.fetch);
    if (!available) throw new Error(tr('update.upToDate'));
    if (!available.asset) throw new Error(tr('update.noInstaller'));
    const file = await downloadInstaller(
      available.asset,
      path.join(app.getPath('temp'), 'pi-desktop-update'),
      net.fetch,
      (p) => broadcast('update:progress', p),
    );
    broadcast('update:progress', { stage: 'launching', received: 0, total: 0 });
    if (process.platform === 'win32') {
      spawn(file, [], { detached: true, stdio: 'ignore' }).unref();
      app.quit();
    } else {
      const error = await shell.openPath(file);
      if (error) throw new Error(error);
    }
  } finally {
    installing = false;
  }
}

/** The pi SDK version the agent host runs: read from the installed package, which sits at the app root. */
function piCoreVersion(): string | undefined {
  try {
    const pkg = path.join(app.getAppPath(), 'node_modules/@earendil-works/pi-coding-agent/package.json');
    const { version } = JSON.parse(fs.readFileSync(pkg, 'utf8'));
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

const handlers: MainHandlers = {
  'plugin:call': (pluginId, method, args) =>
    pluginServer.call(String(pluginId), String(method), Array.isArray(args) ? args : []),
  'app:info': () => ({
    platform: process.platform,
    version: app.getVersion(),
    demo: DEMO,
    dataDir: dataDir(),
    agentDir: piAgentDir(),
    extensionsDir: appExtensionsDir(dataDir()),
    defaultWorktreeDir: defaultWorktreeDir(dataDir()),
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      pi: piCoreVersion(),
    },
  }),
  'window:control': (target: WindowTarget, action: WindowControlAction) => {
    const w = target === 'settings' ? settingsWin : win;
    if (!w || w.isDestroyed()) return;
    if (action === 'minimize') w.minimize();
    else if (action === 'maximize') {
      if (w.isMaximized()) w.unmaximize();
      else w.maximize();
    } else w.close();
  },
  'app:notify': ({ title, body, sessionId }) => {
    if (settingsValue().notify === false) return;
    if (!Notification.isSupported() || (win && !win.isDestroyed() && win.isFocused())) return;
    const n = new Notification({ title, body });
    live.add(n);
    n.on('close', () => live.delete(n));
    n.on('click', () => {
      showMainWindow();
      if (sessionId) win?.webContents.send('session:focus', sessionId);
    });
    n.show();
  },
  'update:check': () => checkForUpdate(app.getVersion(), net.fetch),
  'update:install': () => installUpdate(),
  'app:openExternal': (url) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
  },
  'app:pickFolder': (title) => pickFolder(title),
  'app:pickFiles': (title) => pickFiles(title),
  // Reveal or open a folder the app already knows about; anything else is refused.
  'app:revealPath': (target, reveal) => {
    const abs = knownRoot(target);
    if (reveal || !fs.statSync(abs).isDirectory()) shell.showItemInFolder(abs);
    else void shell.openPath(abs);
  },
  'minutes:reveal': (id) => {
    const recording = String(id);
    const dir = path.join(dataDir(), 'minutes', recording);
    if (!MINUTES_RECORDING_ID.test(recording) || !fs.existsSync(dir)) throw new Error(tr('minutes.recordingMissing'));
    const audio = path.join(dir, 'audio.wav');
    if (fs.existsSync(audio)) shell.showItemInFolder(audio);
    else void shell.openPath(dir);
  },
  // A path a reply mentions. The user clicked it, so both actions are meant: the folder on a plain click,
  // the system's open-with on Ctrl/Cmd+click. `~` is the only shorthand to expand; a path that is gone
  // reports back instead of opening nothing.
  'app:openLocalPath': async (raw, mode) => {
    const abs = path.resolve(String(raw).replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(abs)) throw new Error(`${raw} no longer exists`);
    if (mode === 'folder') shell.showItemInFolder(abs);
    else await openWithSystem(abs);
  },

  'settings:open': (section) => openSettings(section),
  'settings:get': () => settingsPayload(),
  'settings:set': (patch) => saveSettings(patch || {}),
  'sessions:focus': (id) => {
    showMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('session:focus', String(id));
  },
  'pets:save': (pet) => {
    savePet(appPetsDir(dataDir()), pet);
    return petsChanged();
  },
  'pets:remove': (id) => {
    removePet(appPetsDir(dataDir()), String(id));
    // A deleted skin that was in use falls back to the default one.
    if (settingsValue().petSkin === id) store.set('settings', { ...settingsValue(), petSkin: DEFAULT_PET_ID });
    return petsChanged();
  },
  // The card is stored on the host, but the file dialog belongs to this machine.
  'personas:pickCover': async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? win;
    const options: Electron.OpenDialogOptions = {
      title: tr('personas.coverPick'),
      properties: ['openFile'],
      filters: [{ name: tr('personas.coverImages'), extensions: ['png', 'jpg', 'jpeg'] }],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    const file = result.canceled ? undefined : result.filePaths[0];
    if (!file) return null;
    if (fs.statSync(file).size > 12 * 1024 * 1024) throw new Error(tr('personas.coverTooLarge'));
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) throw new Error(tr('personas.coverUnsupported'));
    const width = image.getSize().width;
    let dataUrl = (width > 900 ? image.resize({ width: 900 }) : image).toDataURL();
    // A 900px PNG can still be heavy; shrink once more before refusing.
    if (dataUrl.length > 1_500_000) dataUrl = image.resize({ width: 480 }).toDataURL();
    return { dataUrl };
  },
  'settings:close': () => settingsWin?.close(),
  'diagram:open': (svg) => openDiagram(svg),
  'side:pop': (sessionId, chatId) => openSide(sessionId, chatId),
  'side:pin': (sessionId, chatId, pinned) => {
    const w = sideWindows.get(sideWindowKey(sessionId, chatId))?.w;
    if (!w || w.isDestroyed()) return;
    // 'floating' keeps it above full-screen apps on macOS too.
    w.setAlwaysOnTop(!!pinned, 'floating');
    broadcast('side:window', { sessionId, chatId, pinned: w.isAlwaysOnTop(), open: true });
  },
  'side:dock': (sessionId, chatId) => {
    const key = sideWindowKey(sessionId, chatId);
    const w = sideWindows.get(key)?.w;
    if (!w || w.isDestroyed()) return;
    dockingSide.add(key);
    w.close();
  },
  'side:windows': () =>
    [...sideWindows.values()]
      .filter(({ w }) => !w.isDestroyed())
      .map(({ sessionId, chatId, w }) => ({ sessionId, chatId, pinned: w.isAlwaysOnTop() })),
  'diagram:get': (token) => diagrams.get(token) ?? null,
  'browser-task:select': (sid) => browserTasks.select(sid),
  'browser-task:state': (sid) => browserTasks.view(sid),
  'browser-task:decide': (sid, id, decision) => browserTasks.decide(sid, id, decision),
  'browser-task:visible': (sid, id, visible) => browserTasks.visible(sid, id, visible),
  'artifacts:preview': (id) => openArtifact(String(id)),
  'artifacts:thumbnail': (id) => artifactThumbnail(String(id)),

  'projects:list': () => projects(),
  'projects:add': async () => {
    const dir = await pickFolder();
    if (!dir) return null;
    pendingWorktree = null;
    // A worktree of another repository is not added blindly: the user decides what it means.
    const info = await agent.call<WorktreeInfo | null>('host:worktree', dir).catch(() => null);
    if (info && fs.existsSync(info.mainRoot)) {
      pendingWorktree = info;
      return {
        kind: 'worktree',
        info,
        known: store.get<Project[]>('projects', []).some((p) => p.path === info.mainRoot),
      };
    }
    return { kind: 'added', project: await addProject(dir) };
  },
  'projects:adoptWorktree': async (choice) => {
    const info = pendingWorktree;
    pendingWorktree = null;
    if (!info) return null;
    return choice === 'session'
      ? { project: await addProject(info.mainRoot), adopt: info }
      : { project: await addProject(info.path), adopt: null };
  },
  'projects:remove': (dir) => workspace('projects:remove', dir),
  'projects:addPath': addProject,
  'work:addPath': (dir) => workspace('work:addPath', dir),
  'work:codePolicy': (policy) => workspace('work:codePolicy', policy),
  'work:resolveCode': (dir, selected) => workspace('work:resolveCode', dir, selected),
  'remote:browse': (dir) => browse(dir),
  'remote:list': () => ({ connections: connectionInfos(), active: activeRemote?.info ?? null }),
  'remote:save': (draft) => saveConnection(draft),
  'remote:remove': (id) => removeConnection(id),
  'remote:connect': (id) => connectRemote(id),
  'remote:disconnect': () => disconnectRemote(),
  'remote:serveGet': () => serveState(),
  'remote:serveSet': (patch) => setServe(patch || {}),
  'remote:serveRotate': () => setServe({ token: newRemoteToken() }),
  'work:folders': () => workFolders(),
  'work:addFolder': async () => {
    const dir = await pickFolder();
    return dir ? workspace('work:addPath', dir) : null;
  },
  'work:useFolder': (dir) => workspace('work:useFolder', dir),
  'work:removeFolder': (dir) => workspace('work:removeFolder', dir),
  'work:update': (dir, patch) => workspace('work:update', dir, patch),

  'attachments:import': (sources) => importAttachments(sources),
  'attachments:pick': async () => {
    const options = { title: tr('composer.addFiles'), properties: ['openFile', 'multiSelections'] as const };
    const r = win
      ? await dialog.showOpenDialog(win, { ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog({ ...options, properties: [...options.properties] });
    return r.canceled ? { attachments: [], errors: [] } : importAttachments(r.filePaths.map((p) => ({ path: p })));
  },
  // SAFETY: Electron's async clipboard.read is available at runtime but absent from its bundled type declarations.
  // The archive is chosen on this machine, next to the window asking for it.
  'deepseek:pick': async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? win;
    const options: Electron.OpenDialogOptions = {
      title: tr('ds.pickTitle'),
      properties: ['openFile'],
      filters: [{ name: tr('ds.pickFilter'), extensions: ['zip'] }],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  },
  // The backup or database is chosen on this machine, next to the window asking for it.
  'cherry:pick': async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? win;
    const options: Electron.OpenDialogOptions = {
      title: tr('cherry.pickTitle'),
      properties: ['openFile'],
      filters: [{ name: tr('cherry.pickFilter'), extensions: ['zip', 'sqlite', 'sqlite3', 'db'] }],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  },
  'attachments:clipboard': () =>
    clipboardAttachments(
      () => (clipboard as unknown as { read(): Promise<ClipboardItemLike[]> }).read(),
      importAttachments,
    ),

  'workspace:localFile': async (input) => {
    if (!win) return null;
    const file = localPath(input);
    const real = localPath(fs.realpathSync(file));
    const result = await dialog.showMessageBox(win, {
      type: 'question',
      message: tr('panel.workspaceLocalConfirm'),
      detail: real,
      buttons: [tr('panel.openWorkspaceTarget'), tr('dialog.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return result.response === 0 ? readWorkspaceFile(path.dirname(real), real) : null;
  },
  'app:openTargets': () => openTargets(),
  'terminal:shells': () => terminalShells(),
  'terminal:list': (sessionId) => terminals.list(sessionId),
  'terminal:create': async (sessionId) =>
    terminals.create(sessionId, await sessionCwd(sessionId), settingsValue().terminalShell),
  'terminal:attach': (id) => terminals.attach(id),
  'terminal:text': (id, lines) => terminals.text(id, lines),
  'terminal:write': (id, data) => terminals.write(id, data),
  'terminal:resize': (id, cols, rows) => terminals.resize(id, cols, rows),
  'terminal:close': (id) => terminals.close(id),
  'sessions:openIn': async (id, target, rel) => {
    const resource = await agent.call<string>('host:sessionPath', id, rel || '.');
    const directory = fs.statSync(resource).isDirectory() ? resource : path.dirname(resource);
    return openIn(target, directory, resource);
  },
  // Open or reveal a file the agent produced, constrained to the session or an exact session output.
  'sessions:openPath': async (id, rel, reveal) => {
    const abs = await agent.call<string>('host:sessionPath', id, rel || '.');
    if (reveal) shell.showItemInFolder(abs);
    else {
      const error = await shell.openPath(abs);
      if (error) throw new Error(error);
    }
  },
};

/** Main-handled calls a remote host answers itself. */
const REMOTE_ROUTED = new Set<string>([...REMOTE_WORKSPACE_METHODS, ...REMOTE_TERMINAL_METHODS]);
/** Calls that act on this machine's own files and windows, and so have no remote counterpart. */
const LOCAL_ONLY = new Set<string>([
  'projects:add',
  'projects:adoptWorktree',
  'work:addFolder',
  'sessions:openIn',
  'sessions:openPath',
  'minutes:reveal',
  'workspace:localFile',
  'update:install',
]);

function registerIpc() {
  // Read synchronously by the preload: every window boots with the right theme,
  // sidebar state and default mode instead of flashing a fallback first.
  ipcMain.on('app:boot', (e) => {
    const settings = settingsPayload();
    const palette = settings.palette ?? 'default';
    const dark = settings.resolvedTheme === 'dark';
    e.returnValue = {
      settings,
      theme: { dark, palette, ...PALETTE_THEME[palette][dark ? 'dark' : 'light'] },
      info: { platform: process.platform, version: app.getVersion(), demo: DEMO, agentDir: piAgentDir() },
      remote: activeRemote?.info ?? null,
    } satisfies BootPayload;
  });
  for (const channel of MAIN_CHANNELS) {
    const fn = handlers[channel] as (...args: unknown[]) => unknown;
    ipcMain.handle(channel, (e, ...args) => {
      if (channel.startsWith('browser-task:') && (activeRemote || e.sender !== win?.webContents)) {
        throw new Error('Browser tasks require the local main window.');
      }
      if (activeRemote) {
        // The remote owns the folder lists; what needs this machine's own shell or file manager has no meaning there.
        if (REMOTE_ROUTED.has(channel)) return activeRemote.client.call(channel, ...args);
        if (LOCAL_ONLY.has(channel)) throw new Error('Not available while driving a remote host.');
      }
      return fn(...args);
    });
  }
  for (const channel of HOST_CHANNELS) {
    ipcMain.handle(channel, async (_e, ...args) => {
      if (activeRemote) {
        // The remote sends session-scoped events only for sessions this desktop has opened.
        if (channel === 'sessions:open') await activeRemote.client.watch([String(args[0])]);
        return activeRemote.client.call(channel, ...args);
      }
      // Shells go first: one sitting in the session's worktree would keep it from being deleted.
      if (channel === 'sessions:remove') {
        terminals.closeSession(String(args[0]));
        remoteTerminals.closeSession(String(args[0]));
      }
      const result = agent.call(channel, ...args);
      // The plugin list the windows read is also what main serves files and relays calls from: keep it.
      if (channel === 'plugins:list' || channel === 'plugins:setEnabled') {
        return result.then((list) => {
          pluginServer.remember(list as DesktopPluginInfo[]);
          return list;
        });
      }
      return result;
    });
  }
}

// ------------------------------------------------------------ app

// Enable the native WebMCP surface (document.modelContext / CDP WebMCP domain) for website tools.
if (app.commandLine) {
  const enabled = app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean);
  if (!enabled.includes('WebMCP')) {
    app.commandLine.appendSwitch('enable-features', [...enabled, 'WebMCP', 'WebMCPTesting'].join(','));
  }
}

// Chromium binds KWin's wp_color_manager_v1 on Wayland and logs "Unable to set image transfer
// function" (and on some Chromium versions paints a black window). The app has no HDR surfaces, so
// opt out of the color manager on Wayland; X11 sessions keep Chromium's default.
if (
  process.platform === 'linux' &&
  (process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY) &&
  app.commandLine
) {
  const disabled = app.commandLine
    .getSwitchValue('disable-features')
    .split(',')
    .filter((feature) => feature && feature !== 'WaylandWpColorManagerV1');
  app.commandLine.appendSwitch('disable-features', [...disabled, 'WaylandWpColorManagerV1'].join(','));
}

// The lock is per Electron profile. `make dev` / `make demo` / `npm start` give each run its own
// profile (see scripts/isolated-app.mjs); everything else shares the installed app's, so a second copy quits.
const primary = app.requestSingleInstanceLock();
if (!primary) {
  console.log('[main] another instance is already running; this one will quit');
  app.quit();
}
app.on('second-instance', showMainWindow);

void app.whenReady().then(async () => {
  // quit() does not cancel whenReady: stop before the store, windows and the agent host are made.
  if (!primary) return;
  store = new Store(dataDir());
  setActiveLocale(currentLocale());
  book = new ProjectBook(store);
  migrateLegacyKeys(store);
  // Own folders only; Electron's Chromium profile is left to its platform default.
  fs.mkdirSync(appExtensionsDir(dataDir()), { recursive: true });
  watchPets();
  watchSettings();
  try {
    fs.mkdirSync(worktreeDir(dataDir(), settingsValue().worktreeDir), { recursive: true });
  } catch (err) {
    // An unmounted custom worktree volume must not keep the app from starting.
    console.error('[main] cannot create the worktree folder:', err);
  }
  nativeTheme.themeSource = ['light', 'dark'].includes(String(settingsValue().theme))
    ? (settingsValue().theme as 'light' | 'dark')
    : 'system';
  agent = new AgentClient(
    path.join(here, 'agent.mjs'),
    () => ({ dataDir: dataDir(), agentDir: piAgentDir(), demo: DEMO_ALLOWED, locale: currentLocale() }),
    (event: HostEvent) => {
      // While a remote host is shown, this machine's own sessions stay out of the windows (but still reach the clients it serves).
      if (event.type === 'host_exit') browserTasks.clear();
      if (!activeRemote) routeHostEvent(event);
      remoteServer?.publish(event);
    },
    { run: ({ sid, id, command }) => browserTasks.run(sid, id, command), abort: (id) => browserTasks.abort(id) },
  );
  void agent.start().catch((err) => console.error('[main] agent host failed to start:', err));
  if (DEMO || (DEMO_ALLOWED && !workFolders().length)) ensureDemoWork();
  if (DEMO || (DEMO_ALLOWED && !projects().length)) ensureDemoProject();
  protocol.handle(PLUGIN_SCHEME, (request) => pluginServer.handle(request.url));
  protocol.handle(MINUTES_AUDIO_SCHEME, (request) => serveMinutesAudio(request, dataDir()));
  registerIpc();
  void applyServe();
  nativeTheme.on('updated', () => {
    // Following the system: repaint both windows and tell the renderers.
    if (settingsValue().theme === 'light' || settingsValue().theme === 'dark') return;
    applyThemeToWindows();
    broadcast('settings:changed', settingsPayload());
  });
  createWindow();
  createTray();
  app.on('activate', showMainWindow);
});

app.on('before-quit', async (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  // Quit must look immediate: the host takes up to a few seconds to dispose its sessions, and a
  // window that sits there during the wait is the pause people see after Quit in the tray.
  hideWindowsForQuit();
  tray?.destroy();
  tray = null;
  terminals.closeAll();
  closeRemote();
  remoteTunnel.stop();
  await remoteServer?.stop().catch(() => {});
  await agent?.stop().catch(() => {});
  app.quit();
});
app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
