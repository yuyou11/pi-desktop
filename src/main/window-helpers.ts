// Window creation helpers shared by the main window, settings and side windows:
// navigation hardening, saved bounds, and embedded-guest context menus.
import { Menu, shell, screen, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { tr } from '@shared/i18n/runtime';
import type { Store } from '../agent/store';

const DEV_URL = process.env.ELECTRON_RENDERER_URL;

type WindowOpenDisposition = 'default' | 'foreground-tab' | 'background-tab' | 'new-window' | 'other';

export function harden(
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

export interface WindowState {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

/** Center a child window over the main window, kept inside that display's work area. */
export function centeredOnOwner(
  win: BrowserWindow | null,
  width: number,
  height: number,
): { x: number; y: number } | null {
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
export function savedWindowState(store: Store): WindowState | null {
  const s = store.get<WindowState | null>('windowState', null);
  if (!s || ![s.x, s.y, s.width, s.height].every(Number.isFinite)) return null;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return s.x < a.x + a.width - 80 && s.x + s.width > a.x + 80 && s.y >= a.y - 20 && s.y < a.y + a.height - 80;
  });
  return visible ? s : null;
}
export function trackWindowState(w: BrowserWindow, store: Store) {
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

export function addBrowserEditMenu(owner: BrowserWindow, guest: WebContents) {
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

export function connectWorkspaceGuestInput(owner: BrowserWindow, guest: WebContents, partition: string) {
  addBrowserEditMenu(owner, guest);
  // On Windows a mouse click can reach the guest while keyboard focus stays in the embedder.
  if (process.platform === 'win32')
    guest.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' && mouse.button === 'left' && owner.isFocused()) {
        owner.webContents.send('workspace-web:focus', partition);
      }
    });
}
