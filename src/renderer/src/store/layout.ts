// The workspace tabs and selection belong to the session.
import type { Panels, SessionView, SideChatTab, WorkspaceResourceId, WorkspaceTab } from './types';

/** The fields needed to list and order the workspace tabs; the conversation rows are deliberately absent. */
export type WorkspaceTabsSource = Pick<
  SessionView,
  | 'meta'
  | 'panels'
  | 'detail'
  | 'sessionInfoOpen'
  | 'sideTabs'
  | 'workspaceResources'
  | 'workspaceNewOpen'
  | 'workspaceTabOrder'
>;

export function isWorkspaceResource(tab: WorkspaceTab | null): tab is WorkspaceResourceId {
  return tab?.startsWith('resource:') ?? false;
}

export function isSideChatTab(tab: WorkspaceTab | null): tab is SideChatTab {
  return tab?.startsWith('side:') ?? false;
}

export const sideChatTab = (id: string): SideChatTab => `side:${id}`;
export const sideChatId = (tab: SideChatTab) => tab.slice('side:'.length);

/** A brand new session opens with the conversation alone; every panel is something the user asks for. */
export const DEFAULT_PANELS: Panels = {
  diff: false,
  preview: false,
  files: false,
  terminal: false,
  progress: false,
  tasks: false,
};

/** localStorage, or an in-memory stand-in when it is missing (tests, private modes). */
type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const store: KeyValue = (() => {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Access can throw when storage is disabled; fall through to memory.
  }
  const memory = new Map<string, string>();
  return {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, value),
    removeItem: (key) => void memory.delete(key),
  };
})();

const panelsKey = (id: string) => `pd_panels:${id}`;

export function readPanels(id: string): Panels {
  let saved: Record<string, unknown> | null = null;
  try {
    saved = JSON.parse(store.getItem(panelsKey(id)) ?? 'null');
  } catch {
    saved = null;
  }
  const panels = { ...DEFAULT_PANELS };
  if (saved && typeof saved === 'object') {
    for (const key of Object.keys(DEFAULT_PANELS) as (keyof Panels)[]) {
      const value = saved[key];
      if (typeof value === 'boolean') panels[key] = value;
    }
  }
  return panels;
}

export function writePanels(id: string, panels: Panels) {
  try {
    store.setItem(panelsKey(id), JSON.stringify(panels));
  } catch {
    // A full or blocked storage only costs the memory, never the change itself.
  }
}

const activeTabKey = (id: string) => `pd_workspace_tab:${id}`;
const tabOrderKey = (id: string) => `pd_workspace_tab_order:${id}`;
const PANEL_ORDER: readonly (keyof Panels)[] = ['progress', 'tasks', 'diff', 'preview', 'files', 'terminal'];
const isRegularTab = (tab: unknown): tab is keyof Panels => PANEL_ORDER.some((panel) => panel === tab);

/** Stable rendering order for panel contents, independent of the order of their buttons. */
export function workspacePanelTabs(s: WorkspaceTabsSource, canTerminal: boolean): WorkspaceTab[] {
  const kind = s.meta.kind;
  // Chat has no workspace; the one thing that still opens there is a compression summary the
  // transcript line asks for (the same right-side detail panel the other sessions use).
  if (kind === 'chat') return s.detail?.type === 'compression' ? ['detail'] : [];
  const work = kind === 'work';
  const tabs: WorkspaceTab[] = PANEL_ORDER.filter((tab) => {
    if (!s.panels[tab]) return false;
    if (tab === 'progress') return work;
    if (tab === 'tasks') return true;
    return !work && (tab !== 'terminal' || canTerminal);
  });
  if (s.detail) tabs.push('detail');
  if (s.sessionInfoOpen) tabs.push('sessionInfo');
  tabs.push(...s.sideTabs, ...s.workspaceResources.map((resource) => resource.id));
  if (s.workspaceNewOpen) tabs.push('new');
  return tabs;
}

export function openWorkspaceTabs(s: WorkspaceTabsSource, canTerminal: boolean): WorkspaceTab[] {
  const open = new Set(workspacePanelTabs(s, canTerminal));
  return [...s.workspaceTabOrder.filter((tab) => open.delete(tab)), ...open];
}

export type WorkspaceTabEdge = 'before' | 'after';

export function moveWorkspaceTab(
  s: SessionView,
  canTerminal: boolean,
  tab: WorkspaceTab,
  target: WorkspaceTab,
  edge: WorkspaceTabEdge,
): boolean {
  const tabs = openWorkspaceTabs(s, canTerminal);
  const from = tabs.indexOf(tab);
  const to = tabs.indexOf(target);
  if (from < 0 || to < 0 || from === to) return false;
  const insertAt = to + (edge === 'after' ? 1 : 0) - (from < to ? 1 : 0);
  if (from === insertAt) return false;

  // Preserve the effective selection even when it was falling back to the first tab.
  s.activeTab = selectedWorkspaceTab(s, tabs);
  const open = new Set(tabs);
  tabs.splice(from, 1);
  tabs.splice(insertAt, 0, tab);
  // Keep closed built-in panels in their remembered slots for when they're opened again.
  const slots = [...new Set([...s.workspaceTabOrder.filter((item) => isRegularTab(item) || open.has(item)), ...tabs])];
  let index = 0;
  s.workspaceTabOrder = slots.map((item) => (open.has(item) ? tabs[index++] : item));
  return true;
}

export function readWorkspaceTabOrder(id: string): WorkspaceTab[] {
  try {
    const saved: unknown = JSON.parse(store.getItem(tabOrderKey(id)) ?? 'null');
    return Array.isArray(saved) ? [...new Set(saved.filter(isRegularTab))] : [];
  } catch {
    return [];
  }
}

export function writeWorkspaceTabOrder(id: string, tabs: readonly WorkspaceTab[]) {
  try {
    store.setItem(tabOrderKey(id), JSON.stringify(tabs.filter(isRegularTab)));
  } catch {
    // Storage may be unavailable.
  }
}

export function selectedWorkspaceTab(s: SessionView, tabs: readonly WorkspaceTab[]): WorkspaceTab | null {
  return s.activeTab && tabs.includes(s.activeTab) ? s.activeTab : (tabs[0] ?? null);
}

/** Explicitly opening or selecting any tab also reveals the dock. */
export function activateWorkspaceTab(s: SessionView, tab: WorkspaceTab) {
  s.activeTab = tab;
  s.workspaceHidden = false;
}

export function closeWorkspaceTab(s: SessionView, tab: WorkspaceTab, canTerminal: boolean, remove: () => void) {
  const before = openWorkspaceTabs(s, canTerminal);
  const wasSelected = selectedWorkspaceTab(s, before) === tab;
  remove();
  if (!isRegularTab(tab)) s.workspaceTabOrder = s.workspaceTabOrder.filter((item) => item !== tab);
  const remaining = openWorkspaceTabs(s, canTerminal);
  if (wasSelected) s.activeTab = remaining[before.indexOf(tab)] ?? remaining.at(-1) ?? null;
  if (!remaining.length) s.workspaceExpanded = false;
}

export function readWorkspaceTab(id: string): WorkspaceTab | null {
  try {
    const saved = store.getItem(activeTabKey(id));
    return isRegularTab(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function writeWorkspaceTab(id: string, tab: WorkspaceTab | null) {
  // Transient tabs don't overwrite the last regular selection.
  if (tab && !isRegularTab(tab)) return;
  try {
    if (tab) store.setItem(activeTabKey(id), tab);
    else store.removeItem(activeTabKey(id));
  } catch {
    // Storage may be unavailable.
  }
}

export function forgetPanels(id: string) {
  try {
    store.removeItem(activeTabKey(id));
    store.removeItem(panelsKey(id));
    store.removeItem(tabOrderKey(id));
  } catch {
    // Nothing to do: the entry is unreachable once the session is gone.
  }
}
