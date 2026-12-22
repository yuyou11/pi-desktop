import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type {
  AppInfo,
  DesktopPluginInfo,
  FromPrStage,
  ModelInfo,
  OutputStyle,
  PermissionMode,
  Project,
  SessionKind,
  SettingsPayload,
  SyncStrategy,
  ThinkingLevel,
  WorkProject,
  WorktreeInfo,
} from '@shared/protocol';
import type { RemoteActive } from '@shared/remote';
import type { PersonaCard, PersonaTeam } from '@shared/personas';
import type { KnowledgeBase, KnowledgeBaseDetail, KnowledgeModelStatus, KnowledgeProgress } from '@shared/knowledge';
import type { ScheduledTask } from '@shared/schedule';
import type { ReleaseNote } from '@shared/update';
import { bridge } from '@/lib/api';
import type { ViewMode } from '@/lib/constants';
import type { SessionSummary, SessionView } from './types';

// ------------------------------------------------------------ local preferences

export const read = <T>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
export const savePref = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The in-memory preference still applies if storage is unavailable.
  }
};

export interface Prefs {
  /** Code: the project new sessions start in. */
  project: string | null;
  worktree: boolean;
  mode: PermissionMode;
  model: string | null;
  effort: ThinkingLevel;
  /** Models opted into Fast by default when starting a new session in this profile. */
  fastModels: string[];
  viewMode: ViewMode;
  outputStyle: OutputStyle;
  /** Work: undefined = not chosen yet, null = temporary workspace. */
  workFolder: string | null | undefined;
  previewUrl: string;
  /** Branch bar: merge or rebase when the base branch has moved on. */
  syncStrategy: SyncStrategy;
  /** Persona card the next new session adopts; null means no persona. */
  personaId: string | null;
}

const PREF_KEYS: Record<keyof Prefs, string> = {
  project: 'pd_project',
  worktree: 'pd_worktree',
  mode: 'pd_mode',
  model: 'pd_model',
  effort: 'pd_effort',
  fastModels: 'pd_fast_models',
  viewMode: 'pd_view_mode',
  outputStyle: 'pd_output_style',
  workFolder: 'pd_work_folder',
  previewUrl: 'pd_preview',
  syncStrategy: 'pd_sync_strategy',
  personaId: 'pd_persona',
};

function loadPrefs(): Prefs {
  const p: Prefs = {
    project: read('pd_project', null),
    worktree: read('pd_worktree', true),
    mode: read('pd_mode', 'workspace'),
    model: read('pd_model', null),
    effort: read('pd_effort', 'high'),
    fastModels: read(PREF_KEYS.fastModels, []),
    viewMode: read('pd_view_mode', 'normal'),
    outputStyle: read('pd_output_style', 'default'),
    workFolder: read<string | null | undefined>('pd_work_folder', undefined),
    previewUrl: read('pd_preview', 'http://localhost:5173'),
    syncStrategy: read('pd_sync_strategy', 'merge'),
    personaId: read<string | null>('pd_persona', null),
  };
  if (p.syncStrategy !== 'rebase') p.syncStrategy = 'merge';
  if (!['normal', 'thinking', 'verbose'].includes(p.viewMode)) p.viewMode = 'normal';
  if ((p.mode as string) === 'acceptEdits') p.mode = 'workspace';
  if (!['auto', 'default', 'workspace', 'plan', 'bypass'].includes(p.mode)) p.mode = 'workspace';
  return p;
}

// ------------------------------------------------------------ store

export type PrImportStage = FromPrStage | 'input' | 'folder' | 'opening';

/** The sidebar's two sides. Plain chats share the Work side, whose tab reads "Chat". */
export type AppView = 'code' | 'work';
/** Which side a session belongs to, whatever its kind. */
export const viewOf = (kind: SessionKind): AppView => (kind === 'code' ? 'code' : 'work');

export interface AppState {
  info: AppInfo | null;
  /** The release the startup update check found, for the sidebar's update badge. */
  update: { available: ReleaseNote | null };
  settings: Partial<SettingsPayload>;
  /** Which side of the app is showing. */
  view: AppView;
  current: string | null;
  /** Which welcome the Chat side shows: a plain chat, or a Work task in a folder. */
  welcomeKind: 'chat' | 'work';
  /** The first message, shown as a conversation before the host assigns a session id. */
  creating: { kind: 'draft'; key: string } | { kind: 'task'; key: string; parentId: string; prompt: string } | null;
  /** Request-scoped progress for Start from PR, before normal session setup takes over. */
  prImport: { id: string; stage: PrImportStage } | { error: string; url: string } | null;
  /** How far the DeepSeek chat import has got, for the picker's progress line. */
  chatImport: { done: number; total: number } | null;
  lastByView: Record<AppView, string | null>;
  projects: Project[];
  workFolders: WorkProject[];
  prefs: Prefs;
  models: ModelInfo[];
  /** Thinking levels of the default model (welcome screens). */
  levels: ThinkingLevel[];
  sessions: Record<string, SessionView>;
  /** Sessions playing their archive leave animation; removed once the host confirms. */
  exitingSessions: Record<string, true>;
  paletteOpen: boolean;
  sessionsOpen: boolean;
  /** A footer menu opened by a slash command (/model, /permissions, /context). */
  menu: 'model' | 'mode' | 'context' | null;
  sidebarCollapsed: boolean;
  /** The Customize page replaces the conversation area while it is open. */
  customize: boolean;
  /** The Scheduled tasks page replaces the conversation area while it is open. */
  scheduled: boolean;
  /** The Archived sessions page replaces the conversation area while it is open. */
  archived: boolean;
  /** The Activity heatmap page replaces the conversation area while it is open. */
  activity: boolean;
  /** The Artifacts page (the model's saved pages, preview and publishing) replaces the conversation area while it is open. */
  artifacts: boolean;
  /** The Work Projects page (its projects, or one project's detail) replaces the conversation area while it is open. */
  workProjects: boolean;
  /** The Personas page (persona cards a session can adopt) replaces the conversation area while it is open. */
  personasPage: boolean;
  /** The knowledge-base manager replaces the conversation area while it is open. */
  knowledgePage: boolean;
  /** The Chat-side meeting minutes recorder replaces the conversation area while it is open. */
  minutesPage: boolean;
  /** The MCP services page replaces the conversation area while it is open. */
  mcpPage: boolean;
  knowledge: {
    bases: KnowledgeBase[];
    model: KnowledgeModelStatus | null;
    progress: KnowledgeProgress | null;
    /** The base whose detail page is open, and what it holds. */
    detailId: string | null;
    detail: KnowledgeBaseDetail | null;
  };
  /** Persona cards, with their fields; covers are fetched per card. */
  personas: PersonaCard[];
  /** Persona teams, grouped under the shelf on the Personas page. */
  personaTeams: PersonaTeam[];
  /** A desktop plugin's page replaces the conversation area: `<pluginId>:<pageId>`. */
  pluginPage: string | null;
  /** The desktop plugins of the configured packages (host-owned; `loadPlugins` re-reads it). */
  plugins: DesktopPluginInfo[];
  /** The project whose detail the Projects page shows (its folder), or null for the list. */
  openProject: string | null;
  /** An existing worktree of the selected project that the next new session will run in. */
  adopt: WorktreeInfo | null;
  tasks: ScheduledTask[];
  /** The remote host the whole app is driving (fixed for the life of the window), or null for this machine. */
  remote: RemoteActive | null;
}

const boot = bridge?.boot ?? {};
const initialView = (): AppView => {
  const stored = read<string | null>('cc_mode', null);
  if (stored === 'work' || stored === 'chat') return 'work';
  if (stored === 'code') return 'code';
  return boot.settings?.defaultMode === 'work' ? 'work' : 'code';
};

export const useApp = create<AppState>()(
  immer(() => ({
    info: null,
    update: { available: null },
    settings: boot.settings ?? {},
    view: initialView(),
    welcomeKind: 'chat',
    current: null,
    creating: null,
    prImport: null,
    chatImport: null,
    lastByView: { code: null, work: null },
    projects: [],
    workFolders: [],
    prefs: loadPrefs(),
    models: [],
    levels: [],
    sessions: {},
    exitingSessions: {},
    paletteOpen: false,
    sessionsOpen: false,
    menu: null,
    customize: false,
    scheduled: false,
    archived: false,
    activity: false,
    artifacts: false,
    workProjects: false,
    personasPage: false,
    knowledgePage: false,
    minutesPage: false,
    mcpPage: false,
    knowledge: { bases: [], model: null, progress: null, detailId: null, detail: null },
    personas: [],
    personaTeams: [],
    pluginPage: null,
    plugins: [],
    openProject: null,
    adopt: null,
    tasks: [],
    remote: boot.remote ?? null,
    sidebarCollapsed: boot.settings?.sidebarCollapsed ?? read('cc_collapsed', false),
  })),
);

export const getApp = () => useApp.getState();
export const setApp = (fn: (s: AppState) => void) => useApp.setState(fn);

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  setApp((s) => {
    s.prefs[key] = value;
  });
  savePref(PREF_KEYS[key], value);
}

export function rememberFast(model: string, enabled: boolean) {
  const { fastModels } = getApp().prefs;
  if (fastModels.includes(model) === enabled) return;
  setPref('fastModels', enabled ? [...fastModels, model] : fastModels.filter((id) => id !== model));
}

/** Mutate one session (no-op when it is unknown). */
export function updateSession(id: string, fn: (s: SessionView) => void) {
  setApp((st) => {
    const s = st.sessions[id];
    if (s) fn(s);
  });
}

export const useCurrent = () => useApp((s) => (s.current ? s.sessions[s.current] : undefined));
export const currentSession = () => {
  const s = getApp();
  return s.current ? s.sessions[s.current] : undefined;
};

/** The current session's id, but only while its session object exists. */
export const useCurrentSessionId = () => useApp((s) => (s.current && s.sessions[s.current] ? s.current : null));

const EMPTY_SUMMARIES: SessionSummary[] = [];
let summaries: SessionSummary[] = EMPTY_SUMMARIES;
let summariesById = new Map<string, SessionSummary>();

const sameSummary = (summary: SessionSummary, session: SessionView) =>
  summary.meta === session.meta &&
  summary.pr === session.pr &&
  summary.waiting === session.waiting &&
  summary.running === session.running &&
  summary.compacting === session.compacting &&
  summary.unread === session.unread;

/**
 * A stable list of session summaries for list-like views. The store still holds one live session
 * object per conversation; this only publishes a new array when a field a list actually shows
 * changes, so a streaming reply does not re-render the sidebar, palette or archived pages.
 */
function selectSummaries(sessions: Record<string, SessionView>): SessionSummary[] {
  const values = Object.values(sessions);
  if (values.length === summaries.length) {
    let unchanged = true;
    for (let i = 0; i < values.length; i += 1) {
      if (summaries[i].meta.id !== values[i].meta.id || !sameSummary(summaries[i], values[i])) {
        unchanged = false;
        break;
      }
    }
    if (unchanged) return summaries;
  }
  const next = values.map((session) => {
    const previous = summariesById.get(session.meta.id);
    if (previous && sameSummary(previous, session)) return previous;
    return {
      meta: session.meta,
      pr: session.pr,
      waiting: session.waiting,
      running: session.running,
      compacting: session.compacting,
      unread: session.unread,
    };
  });
  summaries = next;
  summariesById = new Map(next.map((summary) => [summary.meta.id, summary]));
  return next;
}

/** Subscribe to the stable summary list; streaming transcript updates keep the same array. */
export const useSessionSummaries = () =>
  useSyncExternalStore(
    useApp.subscribe,
    () => selectSummaries(useApp.getState().sessions),
    () => EMPTY_SUMMARIES,
  );
export const isWork = (s: SessionView | undefined) => s?.meta.kind === 'work';

export function modelName(models: ModelInfo[], id: string | null | undefined) {
  const m = models.find((x) => `${x.provider}/${x.id}` === id);
  return m ? m.name || m.id : id ? id.split('/').pop()! : 'No model';
}
