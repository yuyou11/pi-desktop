// Everything the UI does: navigation, sending, session settings, panels. State lives
// in the app store; pi events are folded in by transcript.ts.
import { toast } from 'sonner';
import { buildMessage, decodeUserContent, type Attachment } from '@shared/attachments';
import type {
  AgentMessage,
  HostEvent,
  OutputStyle,
  PermissionMode,
  PrThread,
  SessionKind,
  SessionMeta,
  SpawnTask,
  ThinkingLevel,
  UiResponse,
  WorkProjectPatch,
} from '@shared/protocol';
import { decodeReferencePrompt, referencePrompt, type ContextReference } from '@shared/context-reference';
import { cacheHitRate } from '@shared/usage';
import { revealItem } from '@/lib/quote-links';
import { positiveLine } from '@shared/tool-previews';
import { decodePeerMessage } from '@shared/peer-message';
import type {
  KnowledgeBase,
  KnowledgeDirectory,
  KnowledgeHit,
  KnowledgeModelStatus,
  KnowledgePatch,
  KnowledgeProgress,
  KnowledgeSource,
} from '@shared/knowledge';
import { encodeTaskMessage } from '@shared/task-message';
import { typedText } from '@shared/skill-message';
import { call, canTerminal, errText, modKey } from '@/lib/api';
import { resolveCodeProject } from '@/lib/code-project';
import { bashCommand } from '@/lib/bash';
import { getLocale, t } from '@/lib/i18n';
import { markdownSnapshotKey, putMarkdownSnapshot } from '@/lib/markdown-snapshot';
import { readMarkdownSnapshots } from '@/lib/markdown-snapshot-store';
import type { BrowserTaskView } from '@shared/browser-task';
import { workspaceHttpUrl, workspaceWebPartition } from '@shared/workspace-web';
import { cuePet } from '@/lib/pet-cue';
import { showRequestToast } from '@/components/thread/RequestToast';
import { playSound } from '@/lib/sounds';
import { prefersReducedMotion } from '@/lib/motion';
import { COMPACT_WINDOW_WIDTH, desktopCommands, MODES, VIEW_MODES, type ViewMode } from '@/lib/constants';
import { fname, relPath } from '@/lib/format';
import {
  currentSession,
  getApp,
  isWork,
  read,
  rememberFast,
  savePref,
  setApp,
  setPref,
  updateSession,
  viewOf,
  type AppState,
  type AppView,
  type PrImportStage,
} from './app';
import { dialogs } from './dialogs';
import { activeDraft, drafts, getDraft, sessionDraftKey, useDrafts } from './drafts';
import {
  activateWorkspaceTab,
  closeWorkspaceTab,
  forgetPanels,
  isSideChatTab,
  moveWorkspaceTab,
  openWorkspaceTabs,
  selectedWorkspaceTab,
  writePanels,
  writeWorkspaceTab,
  writeWorkspaceTabOrder,
  type WorkspaceTabEdge,
} from './layout';
import { clearSuggestion, primeSuggestion, resumeSuggestion } from './predict';
import { notifyResource, subscribeResource } from './resources';
import { applyMinutesEvent, openMinutesList, setMinutesScreen, setSelectedMinutes } from './minutes';
import { notifyPluginEvent } from '@/plugin/events';
import { chooseBase, workspaceDefaults } from './welcome-branches';
import { projectPathKey } from '@shared/project-path';
import { sessionWorkspace } from '@shared/session-workspace';
import { forgetScroll } from './scroll';
import { askSide, showSide } from './side';
import {
  addOutputs,
  addUiRequest,
  applyPiEvent,
  applyTaskUpdate,
  applyViewMode,
  bashRunning,
  emptySession,
  findByKey,
  hasPendingUser,
  hasThinking,
  newKey,
  pendingRequest,
  push,
  replay,
  resumeStream,
  resolveUi,
  settle,
  startChangeTurn,
  transcriptItems,
  type Effects,
} from './transcript';
import type {
  ChangedFile,
  Detail,
  FileDetail,
  Item,
  ItemOf,
  Panels,
  SessionView,
  WorkspaceResource,
  WorkspaceResourceId,
  WorkspaceTab,
} from './types';

export const fail = (err: unknown) => toast.error(errText(err));

// ------------------------------------------------------------ drafts

export { sessionDraftKey };
export function welcomeDraftKey(st: AppState = getApp()) {
  if (st.view === 'work')
    return st.welcomeKind === 'work' ? `welcome:work:${st.prefs.workFolder || 'scratch'}` : 'welcome:chat';
  return `welcome:code:${st.prefs.project || 'none'}`;
}
const activateDraftFor = () => {
  const st = getApp();
  const key = st.current ? sessionDraftKey(st.current) : welcomeDraftKey(st);
  if (st.creating && st.creating.key !== key) setApp((x) => void (x.creating = null));
  drafts.activate(key);
};

// ------------------------------------------------------------ host events

/** What the transcript folds in: everything but the events answered as they arrive. */
type QueuedEvent = Exclude<HostEvent, { type: 'plugin' | 'session_launch' | 'pr_import' | 'chat_import' }>;
/** Streaming text/thinking deltas are folded at most this often; everything else still runs on the next frame. */
const STREAM_FLUSH_MS = 100;
/** A hidden window has no frame to wait for. */
const HIDDEN_FLUSH_MS = 50;
const STREAM_DELTA_TYPES = new Set(['thinking_delta', 'text_delta']);

/** What the reader actually typed for a message, even after pi expanded skills/templates and
 *  the composer serialized attachments or referenced context around it. */
const typedMessageText = (wire: string) => {
  const text = decodeUserContent(wire).text;
  return typedText(decodeReferencePrompt(text)?.text ?? text).trim();
};

let queue: QueuedEvent[] = [];
/** The flush waiting to run: a frame for ordinary events, or a timer for a stream-only batch. */
let scheduled:
  | { kind: 'frame'; timer?: ReturnType<typeof setTimeout> }
  | { kind: 'stream'; timer: ReturnType<typeof setTimeout> }
  | null = null;

/** A pure token delta: it only grows the live text and can wait for the next coalesced flush. */
const isStreamDelta = (ev: QueuedEvent) => {
  if (ev.type !== 'pi' || ev.event.type !== 'message_update') return false;
  return STREAM_DELTA_TYPES.has(String(ev.event.assistantMessageEvent?.type ?? ''));
};

function scheduleFlush(streamOnly: boolean) {
  if (scheduled) {
    // A real event must not wait behind a stream timer, and deltas queued before it stay in order.
    if (!streamOnly && scheduled.kind === 'stream') {
      clearTimeout(scheduled.timer);
      scheduled = null;
    } else return;
  }
  if (streamOnly) {
    scheduled = { kind: 'stream', timer: setTimeout(flushEvents, STREAM_FLUSH_MS) };
    return;
  }
  if (document.hidden) {
    scheduled = { kind: 'frame', timer: setTimeout(flushEvents, HIDDEN_FLUSH_MS) };
  } else {
    scheduled = { kind: 'frame' };
    requestAnimationFrame(flushEvents);
  }
}

/** Events arrive one IPC message at a time; fold a frame's worth into one render. */
export function handleHostEvent(ev: HostEvent) {
  // Login prompts belong to the settings window; model changes refresh the pickers.
  if (ev.type === 'auth_prompt' || ev.type === 'auth_event') return;
  if (ev.type === 'minutes') {
    applyMinutesEvent(ev.recording);
    return;
  }
  // Host-owned data: the views showing it read it again, each its own way (see store/resources.ts).
  if (ev.type === 'changed') {
    notifyResource(ev.resource);
    return;
  }
  if (ev.type === 'remote_link') {
    const was = getApp().remote?.state;
    if (ev.state !== 'connected') restoreTaskSource();
    setApp((st) => void (st.remote && (st.remote.state = ev.state)));
    // Events were missed while the link was down: reload what the host holds.
    if (ev.state === 'connected' && was && was !== 'connected') void resyncRemote();
    return;
  }
  // A desktop plugin spoke: its open pages hear it, and the windows show what it asked to show.
  if (ev.type === 'plugin') {
    notifyPluginEvent(ev.pluginId, ev.event);
    if (ev.event.kind === 'notify') toast(ev.event.message);
    else if (ev.event.kind === 'error') toast.error(ev.event.message);
    return;
  }
  if (ev.type === 'session_launch') {
    if (ev.phase === 'starting') previewTask(ev.sessionId, ev.launchId, ev.kind, ev.prompt);
    else if (ev.phase === 'created') taskCreated(ev.launchId, ev.meta);
    else if (restoreTaskSource(ev.launchId)) fail(ev.error);
    return;
  }
  if (ev.type === 'pr_import') {
    setApp((st) => {
      const pending = st.prImport;
      if (pending && 'id' in pending && pending.id === ev.requestId) pending.stage = ev.stage;
    });
    return;
  }
  if (ev.type === 'chat_import') {
    setApp((st) => void (st.chatImport = { done: ev.done, total: ev.total }));
    return;
  }
  // An interrupted remote/host request will not necessarily get its completion event.
  if (ev.type === 'host_exit') restoreTaskSource();
  queue.push(ev);
  scheduleFlush(isStreamDelta(ev));
}

function flushEvents() {
  scheduled = null;
  const events = queue;
  queue = [];
  const effects: [string, Effects][] = [];
  const recoveries: [string, Item & { kind: 'user' }][] = [];
  const removed: string[] = [];
  let currentRemoved = false;
  setApp((st) => {
    const view = st.prefs.viewMode;
    for (const ev of events) {
      if (ev.type === 'changed') continue;
      if (
        ev.type === 'auth_prompt' ||
        ev.type === 'auth_event' ||
        ev.type === 'remote_link' ||
        ev.type === 'localModel' ||
        ev.type === 'minutes' ||
        ev.type === 'terminal_data' ||
        ev.type === 'terminal_exit'
      )
        continue;
      if (ev.type === 'host_exit') {
        for (const s of Object.values(st.sessions)) {
          if (s.running) settle(s, true, view);
          s.suggestionEligible = false;
          effects.push([s.meta.id, { suggestion: 'clear' }]);
          s.hostEpoch++;
          s.sideTabs = [];
          s.workspaceTabOrder = s.workspaceTabOrder.filter((tab) => !isSideChatTab(tab));
          if (isSideChatTab(s.activeTab)) s.activeTab = openWorkspaceTabs(s, canTerminal)[0] ?? null;
          if (!openWorkspaceTabs(s, canTerminal).length) s.workspaceExpanded = false;
          s.loaded = false;
          s.queuedPeers = [];
          s.compacting = false;
          s.setup = null;
          s.waiting = null;
          for (const key of s.pendingUser) {
            const p = findByKey(s, key);
            if (p?.kind !== 'user') continue;
            p.exited = true;
            // Unacknowledged submissions still own their locked draft. Acknowledged
            // queues already cleared it, so recover the retained message.
            if (p.acknowledged && !p.delivered) recoveries.push([s.meta.id, { ...p }]);
            s.items = s.items.filter((i) => i.key !== key);
          }
          s.pendingUser = [];
          for (const i of s.items)
            if ((i.kind === 'perm' || i.kind === 'ask' || i.kind === 'plan') && i.requestId) {
              i.requestId = null;
              i.resolved ??= 'cancelled';
            }
        }
        const cur = st.current && st.sessions[st.current];
        if (cur) {
          const tail = ev.stderr.trim().split('\n').slice(-6).join('\n');
          push(
            cur,
            {
              kind: 'note',
              key: newKey(),
              level: 'error',
              text: `${t('act.hostExit', { code: String(ev.code) })}${tail ? `\n${tail}` : ''}`,
            },
            view,
          );
        }
        continue;
      }
      if (ev.type === 'knowledge') {
        const update = ev.update as KnowledgeProgress;
        st.knowledge.progress = update;
        if (update.kind === 'download' && update.total > 0 && update.done >= update.total) {
          st.knowledge.model = {
            ...(st.knowledge.model ?? { dir: '', missing: [], downloading: false }),
            ready: true,
            downloading: false,
            bytes: update.total,
          };
        }
        continue;
      }
      if (ev.type === 'removed') {
        removed.push(ev.sessionId);
        delete st.sessions[ev.sessionId];
        delete st.exitingSessions[ev.sessionId];
        for (const side of ['code', 'work'] as const)
          if (st.lastByView[side] === ev.sessionId) st.lastByView[side] = null;
        if (st.current === ev.sessionId) {
          st.current = null;
          currentRemoved = true;
        }
        continue;
      }
      let s = st.sessions[ev.sessionId];
      if (ev.type === 'meta') {
        if (s) s.meta = ev.meta;
        else st.sessions[ev.sessionId] = emptySession(ev.meta);
        continue;
      }
      if (!s) continue;
      switch (ev.type) {
        case 'pi':
          effects.push([s.meta.id, applyPiEvent(s, ev.event, view)]);
          break;
        case 'task':
          applyTaskUpdate(s, ev.update);
          if (ev.update.state !== 'running') effects.push([s.meta.id, { scheduleChanges: true }]);
          break;
        case 'ui_request': {
          const r = addUiRequest(s, ev.request, view);
          if (r.openPlan) showDetail(s, { type: 'plan', key: r.openPlan });
          effects.push([
            s.meta.id,
            { waiting: ev.request, suggestion: ev.request.kind === 'questions' ? 'clear' : undefined },
          ]);
          break;
        }
        case 'ui_resolved':
          resolveUi(s, ev.requestId, ev.label);
          break;
        case 'setup':
          s.setup = ev.steps;
          break;
        case 'pr':
          if (ev.status) {
            // A PR that did not exist when the bar was hidden is news: show the bar again.
            if (s.pr?.num !== ev.status.num) s.prHidden = false;
            // New comments on a PR whose diff is on screen should appear there without a refresh.
            if (s.panels.diff && (s.pr?.num !== ev.status.num || s.pr.comments !== ev.status.comments)) {
              const sid = s.meta.id;
              queueMicrotask(() => void loadPrThreads(sid));
            }
            s.pr = ev.status;
            s.meta.pr = { num: ev.status.num, url: ev.status.url, state: ev.status.state, draft: ev.status.draft };
          } else {
            s.pr = null;
            // A missing forge snapshot does not undo a known merge. The host keeps that summary.
            if (s.meta.pr?.state !== 'merged') s.meta.pr = null;
          }
          break;
        case 'git_fetched':
          effects.push([s.meta.id, { scheduleChanges: true }]);
          break;
        case 'status':
          if (ev.status === 'idle' && s.running) effects.push([s.meta.id, settle(s, false, view)]);
          break;
        case 'notify':
          // Problems interrupt; info-level notices join the transcript instead.
          if (ev.level === 'error') {
            toast.error(ev.message);
            playSound('error');
            cuePet('error');
            if (ev.clientId) {
              // A prompt that passed preflight but failed before delivery: mark it and bring the draft back.
              const target = s.items.find(
                (i): i is ItemOf<'user'> => i.kind === 'user' && i.clientId === ev.clientId && !i.delivered,
              );
              if (target) {
                target.failed = true;
                target.queued = false;
                if (target.submission) drafts.recover(sessionDraftKey(s.meta.id), target.submission);
              }
            }
          } else if (ev.level === 'warning') toast.warning(ev.message);
          else push(s, { kind: 'note', key: newKey(), text: ev.message }, view);
          break;
        case 'context_compressed':
          if (s.items.some((i) => i.kind === 'compression' && i.at === ev.at && i.summary === ev.summary)) break;
          push(
            s,
            {
              kind: 'compression',
              key: newKey(),
              summary: ev.summary,
              messages: ev.messages,
              tokens: ev.tokens,
              at: ev.at,
            },
            view,
          );
          break;
        case 'session_outputs':
          addOutputs(s, ev.files);
          break;
        case 'editor_text':
          effects.push([s.meta.id, { editorText: ev.text }]);
          break;
        case 'extension_error':
          toast.error(t('act.extensionError', { error: ev.error }));
          break;
      }
      s = st.sessions[ev.sessionId];
    }
  });
  for (const id of removed) {
    forgetPanels(id);
    forgetScroll(id);
    fileRequests.delete(id);
    drafts.forget(sessionDraftKey(id));
  }
  if (currentRemoved) showWelcome();
  for (const [id, item] of recoveries) if (item.submission) drafts.recover(sessionDraftKey(id), item.submission);
  const suggestions = new Map<string, NonNullable<Effects['suggestion']>>();
  for (const [id, fx] of effects) {
    runEffects(id, fx);
    if (fx.suggestion) suggestions.set(id, fx.suggestion);
  }
  // A newer turn may have started and even finished in the same batch.
  for (const [id, suggestion] of suggestions) {
    if (suggestion === 'predict') void primeSuggestion(id);
    else clearSuggestion(id);
  }
}

function runEffects(id: string, fx: Effects) {
  const s = getApp().sessions[id];
  if (!s) return;
  const isCur = getApp().current === id;
  if (fx.scheduleChanges) scheduleChanges(id);
  if (fx.refreshStats) void refreshStats(id);
  if (fx.pruneOutputs && isWork(s)) void pruneOutputs(id);
  if (fx.prCreated) call('sessions:update', id, { pr: fx.prCreated }).catch(() => {});
  if (fx.editorText !== undefined) drafts.setText(sessionDraftKey(id), fx.editorText);
  if (fx.settled && !fx.settled.aborted) {
    playSound('done');
    cuePet('done');
  }
  if (fx.waiting) playSound('ask');
  // Away = another session is open, or the window is hidden / not in front.
  const away = !isCur || document.hidden || !document.hasFocus();
  if (fx.settled && away) {
    if (!isCur) updateSession(id, (x) => void (x.unread = true));
    call('app:notify', {
      title: s.meta.title,
      body: t(fx.settled.aborted ? 'act.notifyInterrupted' : 'act.notifyFinished'),
      sessionId: id,
    }).catch(() => {});
  }
  const request = fx.waiting;
  if (request && away && pendingRequest(s, request.id)) {
    if (!isCur || document.hidden) {
      const pending = () => pendingRequest(getApp().sessions[id], request.id);
      showRequestToast(id, s.meta.title, request, {
        answer(response, label) {
          const item = pending();
          if (item) answerUi(id, item.key, response, label);
        },
        async open() {
          if (!pending()) return;
          await openSession(id);
          const item = pending(); // Opening an unloaded session replays it with new item keys.
          if (getApp().current !== id || !item) return;
          if (item.kind === 'plan') openPlan(id, item.key);
          else if (item.kind === 'perm') requestAnimationFrame(() => revealItem(item.key));
        },
      });
    }
    call('app:notify', { title: s.meta.title, body: t('act.notifyNeedsApproval'), sessionId: id }).catch(() => {});
  }
}

// ------------------------------------------------------------ boot

export async function bootstrap() {
  // Secondary lists must not hold the splash hostage. They start together with the
  // critical shell data and publish themselves when ready.
  void reloadTasks();
  void loadPersonas();
  const [info, projects, sessions, folders] = await Promise.all([
    call('app:info'),
    call('projects:list'),
    call('sessions:list'),
    call('work:folders'),
  ]);
  setApp((st) => {
    st.info = info;
    st.projects = projects;
    if (!projects.some((p) => p.path === st.prefs.project)) st.prefs.project = projects[0]?.path ?? null;
    for (const meta of sessions) {
      st.sessions[meta.id] = emptySession(meta);
      st.sessions[meta.id].running = meta.status === 'running';
    }
    st.workFolders = folders;
    const f = st.prefs.workFolder;
    if (f === undefined || (f && !folders.some((x) => x.path === f))) st.prefs.workFolder = folders[0]?.path ?? null;
  });
  // Not part of the critical boot: the sidebar badge appears when GitHub answers.
  void checkForUpdates().catch(() => {});
  void loadKnowledge();
  // Reopen where the user left off instead of the new-session page.
  const last = read<string | null>('pd_last_session', null);
  const lastSession = last ? getApp().sessions[last] : undefined;
  if (lastSession && !lastSession.meta.archived) void openSession(last!);
  else showWelcome();
  // Model metadata and thinking levels refine the already-usable composer.
  void loadModels();
}

/** Startup update check; network failures stay silent and simply leave the badge hidden. */
export async function checkForUpdates() {
  const check = await call('update:check');
  setApp((st) => {
    st.update.available = check?.available ?? null;
  });
  return check;
}

/** After the link to a remote host came back: its sessions moved on without us, so read them again. */
async function resyncRemote() {
  try {
    const [sessions, projects, folders] = await Promise.all([
      call('sessions:list'),
      call('projects:list'),
      call('work:folders'),
    ]);
    const nextIds = new Set(sessions.map((meta) => meta.id));
    const removed: string[] = [];
    setApp((st) => {
      st.projects = projects;
      st.workFolders = folders;
      for (const meta of sessions) {
        const known = st.sessions[meta.id];
        if (!known) {
          st.sessions[meta.id] = emptySession(meta);
          st.sessions[meta.id].running = meta.status === 'running';
          continue;
        }
        known.meta = meta;
        known.running = meta.status === 'running';
        known.compacting = false;
        known.loaded = false;
      }
      // Sessions deleted on the remote while the link was down must disappear too.
      for (const id of Object.keys(st.sessions)) {
        if (nextIds.has(id)) continue;
        removed.push(id);
        delete st.sessions[id];
        delete st.exitingSessions[id];
        for (const view of ['code', 'work'] as const) if (st.lastByView[view] === id) st.lastByView[view] = null;
        if (st.current === id) st.current = null;
      }
    });
    for (const id of removed) {
      forgetPanels(id);
      forgetScroll(id);
      fileRequests.delete(id);
      drafts.forget(sessionDraftKey(id));
    }
    const cur = getApp().current;
    if (cur && getApp().sessions[cur]) await openSession(cur);
    else if (removed.length && !cur) showWelcome();
    await loadModels();
  } catch (err) {
    fail(err);
  }
}

export async function loadModels() {
  try {
    const { models, defaultModel } = await call('models:list');
    const info = getApp().info;
    setApp((st) => {
      st.models = models;
      const ids = models.map((m) => `${m.provider}/${m.id}`);
      if (!st.prefs.model || !ids.includes(st.prefs.model)) {
        // Prefer a real model when one is configured; otherwise the offline demo model.
        const real = ids.find((i) => !i.startsWith('demo/'));
        st.prefs.model = info?.demo
          ? 'demo/demo-coder'
          : defaultModel && !defaultModel.startsWith('demo/')
            ? defaultModel
            : real || 'demo/demo-coder';
      }
    });
    const levels = await call('models:levels', getApp().prefs.model).catch(() => []);
    setApp((st) => void (st.levels = levels));
    await reloadSessionLevels();
  } catch (err) {
    fail(err);
  }
}

/**
 * A model's capabilities are edited in Settings while open sessions hold their own copy of the level list
 * (they took it from the host when they were opened). Re-read each distinct session model once, so the
 * composer's effort menu follows the configuration; pi clamps a level the model no longer offers.
 */
async function reloadSessionLevels() {
  const wanted = [
    ...new Set(
      Object.values(getApp().sessions)
        .filter((s) => s.loaded && s.model)
        .map((s) => s.model as string),
    ),
  ];
  if (!wanted.length) return;
  const read = new Map(
    await Promise.all(
      wanted.map(async (model) => [model, await call('models:levels', model).catch(() => null)] as const),
    ),
  );
  setApp((st) => {
    for (const s of Object.values(st.sessions)) {
      const levels = s.model ? read.get(s.model) : null;
      if (levels) s.levels = levels;
    }
  });
}

/** The Work folder list, as the host holds it (the model's notes and edits land in it). */
async function reloadWorkFolders() {
  const folders = await call('work:folders').catch(() => null);
  if (folders) setApp((st) => void (st.workFolders = folders));
}

/** The scheduled tasks, as the host holds them (the model and the scheduler both change them). */
async function reloadTasks() {
  const tasks = await call('tasks:list').catch(() => null);
  if (tasks) setApp((st) => void (st.tasks = tasks));
}

/** The Code projects this window shows (sidebar groups, the new-session chip). */
async function reloadProjects() {
  const projects = await call('projects:list').catch(() => null);
  if (!projects) return;
  setApp((st) => {
    st.projects = projects;
    if (!projects.some((p) => p.path === st.prefs.project)) st.prefs.project = projects[0]?.path ?? null;
  });
}

// The lists this window keeps for its sidebar, composer and pages alike. The host announces a change and
// they are read again here, so a change arrives without the event having to carry the data.
subscribeResource('models', () => void loadModels());
subscribeResource('projects', () => void reloadProjects());
subscribeResource('workFolders', () => void reloadWorkFolders());
subscribeResource('tasks', () => void reloadTasks());
subscribeResource('sessionResources', () => {
  for (const s of Object.values(getApp().sessions)) if (s.loaded) void revalidateSession(s.meta.id);
});

/**
 * The desktop plugins of the packages configured for the project in view: the sidebar's plugin pages and
 * the page itself read this one copy. The host owns the list and announces a change.
 */
export function loadPlugins() {
  const st = getApp();
  void call('plugins:list', st.view === 'work' ? null : st.prefs.project)
    .then((plugins) => setApp((s) => void (s.plugins = plugins)))
    .catch(() => {});
}
subscribeResource('plugins', () => void loadPlugins());
subscribeResource('personas', () => void loadPersonas());
subscribeResource('knowledge', () => void loadKnowledge());

// ------------------------------------------------------------ navigation

/** Every full-page view off; the caller then turns its own on. */
const noPage = (st: AppState) => {
  st.creating = null;
  st.customize = false;
  st.scheduled = false;
  st.archived = false;
  st.activity = false;
  st.artifacts = false;
  st.workProjects = false;
  st.personasPage = false;
  st.knowledgePage = false;
  st.minutesPage = false;
  st.mcpPage = false;
  st.pluginPage = null;
};

export function showCustomize() {
  setApp((st) => {
    noPage(st);
    st.customize = true;
    st.menu = null;
  });
}

export function showScheduled() {
  setApp((st) => {
    noPage(st);
    st.scheduled = true;
    st.menu = null;
  });
}

export function showActivity() {
  setApp((st) => {
    noPage(st);
    st.activity = true;
    st.menu = null;
  });
}

/** Leave the Activity page and go back to the conversation (or welcome) underneath. */
export function closeActivity() {
  setApp((st) => {
    st.activity = false;
  });
}

export function showProjects(path: string | null = null) {
  setApp((st) => {
    noPage(st);
    st.workProjects = true;
    st.openProject = path;
    st.menu = null;
  });
}

export function showArtifacts() {
  setApp((st) => {
    noPage(st);
    st.artifacts = true;
    st.menu = null;
  });
}

export function showArchived() {
  setApp((st) => {
    noPage(st);
    st.archived = true;
    st.menu = null;
  });
}

/** The persona cards a session can adopt; the cards themselves live on the host. */
export function showPersonas() {
  setApp((st) => {
    noPage(st);
    st.personasPage = true;
    st.menu = null;
  });
  void loadPersonas();
}

/** The knowledge bases and their shared embedding model; the host owns both. */
export function showKnowledge() {
  setApp((st) => {
    noPage(st);
    st.knowledgePage = true;
    st.menu = null;
  });
  void loadKnowledge();
}

/** Open the Chat-side meeting minutes recorder/list. */
export function showMinutes() {
  openMinutesList();
  setApp((st) => {
    noPage(st);
    st.minutesPage = true;
    st.menu = null;
  });
}

/** Leave the minutes page; an active recording keeps running in the recorder service. */
export function closeMinutes() {
  setApp((st) => {
    st.minutesPage = false;
  });
}

/** Open the MCP services page, reusing the connectors management UI. */
export function showMcp() {
  setApp((st) => {
    noPage(st);
    st.mcpPage = true;
    st.menu = null;
  });
}

/** Leave the MCP services page and go back to the conversation (or welcome) underneath. */
export function closeMcp() {
  setApp((st) => {
    st.mcpPage = false;
  });
}

/** Leave the manager page and go back to the conversation (or welcome) underneath. */
export function closeKnowledge() {
  setApp((st) => {
    st.knowledgePage = false;
    st.knowledge.detailId = null;
    st.knowledge.detail = null;
  });
}

export async function loadKnowledge() {
  try {
    const [bases, model] = await Promise.all([call('knowledge:list'), call('knowledge:modelStatus')]);
    if (!Array.isArray(bases)) return;
    setApp((st) => {
      st.knowledge.bases = bases as KnowledgeBase[];
      st.knowledge.model = model as KnowledgeModelStatus;
    });
    const id = getApp().knowledge.detailId;
    if (id && !bases.some((base) => base.id === id)) closeKnowledgeDetail();
    else if (id) await loadKnowledgeDetail(id);
  } catch (err) {
    toast.error(errText(err));
  }
}

/** Open one base's detail page; null goes back to the list. */
/** One directory of the base's imported files, for the detail page's browser. */
export async function browseKnowledge(id: string, path: string): Promise<KnowledgeDirectory> {
  return call('knowledge:browse', id, path);
}

export async function openKnowledgeBase(id: string | null) {
  if (!id) {
    closeKnowledgeDetail();
    return;
  }
  setApp((st) => {
    st.knowledge.detailId = id;
  });
  await loadKnowledgeDetail(id);
}

export function closeKnowledgeDetail() {
  setApp((st) => {
    st.knowledge.detailId = null;
    st.knowledge.detail = null;
  });
}

async function loadKnowledgeDetail(id: string) {
  try {
    const detail = await call('knowledge:detail', id);
    setApp((st) => {
      if (st.knowledge.detailId === id) st.knowledge.detail = detail;
    });
  } catch (err) {
    toast.error(errText(err));
  }
}

/** Ask for a name and create an empty base; sources are added on its detail page. */
export async function createKnowledgeBase() {
  const name = await dialogs.prompt(t('kb.newName'), '', { action: t('kb.create') });
  if (!name?.trim()) return;
  try {
    const base = await call('knowledge:create', { name: name.trim() });
    await loadKnowledge();
    await openKnowledgeBase(base.id);
    toast.success(t('kb.created', { name: base.name }));
  } catch (err) {
    toast.error(errText(err));
  }
}

/** Add one file or a folder to the open base, through the native picker. */
export async function addKnowledgeSources(id: string, kind: KnowledgeSource['kind']) {
  const paths =
    kind === 'folder'
      ? [await call('app:pickFolder', t('kb.pickFolderTitle'))].filter((path): path is string => Boolean(path))
      : await call('app:pickFiles', t('kb.pickFilesTitle'));
  if (paths.length === 0) return;
  try {
    const base = await call(
      'knowledge:addSources',
      id,
      paths.map((path) => ({ path, kind })),
    );
    setApp((st) => {
      if (st.knowledge.detail?.base.id === id) st.knowledge.detail.base = base;
    });
    await loadKnowledge();
  } catch (err) {
    toast.error(errText(err));
  }
}

/** Drop one file from the index; its folder source stays. */
export async function removeKnowledgeFile(id: string, path: string) {
  try {
    await call('knowledge:removeFile', id, path);
    await loadKnowledge();
  } catch (err) {
    toast.error(errText(err));
  }
}

export async function removeKnowledgeSource(id: string, path: string) {
  try {
    await call('knowledge:removeSource', id, path);
    await loadKnowledge();
  } catch (err) {
    toast.error(errText(err));
  }
}

export async function updateKnowledgeBase(id: string, patch: KnowledgePatch) {
  try {
    await call('knowledge:update', id, patch);
    await loadKnowledge();
  } catch (err) {
    toast.error(errText(err));
  }
}

export async function indexKnowledgeBase(id: string, force = false) {
  try {
    await call('knowledge:index', id, force);
  } catch (err) {
    toast.error(errText(err));
  }
}

export async function cancelKnowledgeIndex(id: string) {
  try {
    await call('knowledge:cancelIndex', id);
  } catch (err) {
    toast.error(errText(err));
  }
}

export async function removeKnowledgeBase(id: string) {
  try {
    await call('knowledge:remove', id);
    await loadKnowledge();
  } catch (err) {
    toast.error(errText(err));
  }
}

/** One test query from the manager page; the page owns the results it shows. */
export async function searchKnowledgeBase(
  id: string,
  query: string,
  topK?: number,
  signal?: AbortSignal,
): Promise<KnowledgeHit[]> {
  const searchId = signal ? crypto.randomUUID() : undefined;
  const cancel = () => {
    if (searchId) void call('knowledge:cancelSearch', searchId).catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await call('knowledge:search', { ids: [id], query, topK, searchId });
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/** Attach the given bases to the open conversation (empty list = none). */
export function setSessionKnowledge(ids: string[]) {
  const id = getApp().current;
  if (!id) return;
  void call('sessions:setKnowledge', id, ids)
    .then((meta) => {
      setApp((st) => {
        const s = st.sessions[id];
        if (s) s.meta = meta;
      });
    })
    .catch((err: unknown) => toast.error(errText(err)));
}

export async function loadPersonas() {
  try {
    const [personas, teams] = await Promise.all([call('personas:list'), call('personas:teams')]);
    if (!Array.isArray(personas)) return;
    setApp((st) => {
      st.personas = personas;
      st.personaTeams = Array.isArray(teams) ? teams : [];
      // A card deleted elsewhere must not stay selected for the next session.
      if (st.prefs.personaId && !personas.some((p) => p.id === st.prefs.personaId)) st.prefs.personaId = null;
    });
  } catch (err) {
    toast.error(errText(err));
  }
}

/** A desktop plugin's page, named `<pluginId>:<pageId>` (see `PluginPage`). */
export function showPluginPage(key: string) {
  setApp((st) => {
    noPage(st);
    st.pluginPage = key;
    st.menu = null;
  });
}

export function setView(view: AppView) {
  setApp((st) => {
    st.view = view;
    st.menu = null;
    noPage(st);
  });
  try {
    localStorage.setItem('cc_mode', JSON.stringify(view));
  } catch {
    // Storage can be unavailable; the in-memory preference still applies.
  }
  const last = getApp().lastByView[view];
  const s = last ? getApp().sessions[last] : undefined;
  if (s && !s.meta.archived) void openSession(last!);
  else showWelcome();
}

/** The Chat side lands on a chat; `kind: 'work'` is the Work task page behind 新任务. */
export function showWelcome(welcomeKind: 'chat' | 'work' = 'chat') {
  setApp((st) => {
    noPage(st);
    st.current = null;
    st.welcomeKind = welcomeKind;
    st.lastByView[st.view] = null;
  });
  savePref('pd_last_session', null);
  activateDraftFor();
}

/** The Work task page: a folder and the ideas for it; the first message starts a Work session. */
export const showTaskWelcome = () => showWelcome('work');

const openingSessions = new Map<string, Promise<void>>();

export async function openSession(id: string, fresh = false) {
  const s = getApp().sessions[id];
  if (!s) return;
  const view = viewOf(s.meta.kind);
  // A session that moved on while it was closed opens at its newest message instead of
  // the place the user left it at; everything else returns to where they were.
  if (s.unread) forgetScroll(id);
  setApp((st) => {
    noPage(st);
    st.current = id;
    st.view = view;
    // Starting a session is slow (extensions, MCP): show that it is happening instead of an empty page.
    if (!st.sessions[id].loaded && !st.sessions[id].setup)
      st.sessions[id].setup = [{ id: 'agent', label: t('act.stepAgent'), state: 'running' }];
    st.lastByView[view] = id;
    st.sessions[id].unread = false;
  });
  try {
    localStorage.setItem('cc_mode', JSON.stringify(view));
  } catch {
    // Storage can be unavailable; the in-memory preference still applies.
  }
  savePref('pd_last_session', id);
  activateDraftFor();
  resumeSuggestion();
  // One open per session at a time: double clicks, boot restore plus a click, or two remote
  // clients must not fetch two snapshots whose replays can overwrite each other's live events.
  const pendingOpen = !fresh ? openingSessions.get(id) : undefined;
  if (pendingOpen) return pendingOpen;
  const load = async () => {
    if (!fresh && view === 'code') await ensureInteractiveProject(s.meta.projectPath);
    if (!fresh && s.loaded) {
      void revalidateSession(id);
      if (view === 'code' && getApp().sessions[id]?.panels.files) void loadFiles(id);
      return;
    }
    try {
      const r = await call('sessions:open', id);
      if (!fresh)
        await Promise.race([
          preloadMarkdownSnapshots(id, r.messages),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]);
      setApp((st) => {
        const x = st.sessions[id];
        if (!x) return;
        x.meta = r.meta;
        if (!fresh) {
          replay(x, r.messages, st.prefs.viewMode, r.isStreaming);
          x.queuedPeers = r.queuedPeers;
          // The reopened transcript starts at the summary; the messages it replaced are loaded on demand.
          markCompactionHistory(x, r.hiddenMessages);
          markHandoffHistory(x, r.handoffMessages);
        }
        x.loaded = true;
        x.setup = null;
        x.compacting = r.isCompacting;
        // A new session is about to run its first message: the answer here predates it.
        if (!fresh) x.running = r.isStreaming;
        // The run began before this window opened the session: count from the message that started it.
        if (x.running && !x.t0) {
          const started = x.items.findLast((i): i is ItemOf<'user'> => i.kind === 'user');
          x.t0 = started?.timestamp ?? Date.now();
        }
        x.model = r.model;
        x.thinking = r.thinking;
        x.levels = r.levels;
        x.ctxPct = r.stats?.contextUsage?.percent ?? null;
        x.cacheRate = r.stats ? cacheHitRate(r.stats.tokens) : null;
        x.cost = r.stats?.cost ?? null;
        for (const req of r.pending) addUiRequest(x, req, st.prefs.viewMode);
        // pi appends a streaming reply to `messages` only when it ends: resume its live tail.
        if (r.streamingMessage && r.isStreaming) resumeStream(x, r.streamingMessage, st.prefs.viewMode);
      });
      void loadCommands(id);
      if (view === 'code') {
        void loadChanges(id);
        // A restored Files tab did not go through togglePanel. Wait for open to prepare its worktree.
        if (getApp().sessions[id]?.panels.files) void loadFiles(id);
      }
    } catch (err) {
      setApp((st) => {
        const x = st.sessions[id];
        if (!x) return;
        x.setup = null;
        push(
          x,
          { kind: 'note', key: newKey(), level: 'error', text: t('act.openFailed', { error: errText(err) }) },
          st.prefs.viewMode,
        );
      });
    }
  };
  const run = load();
  if (!fresh) {
    openingSessions.set(id, run);
    const cleanup = () => {
      if (openingSessions.get(id) === run) openingSessions.delete(id);
    };
    run.then(cleanup, cleanup);
  }
  await run;
}

/** The slash commands and skills an open session offers; the host composes them from what is installed now. */
async function loadCommands(id: string) {
  const commands = await call('sessions:commands', id).catch(() => null);
  if (commands)
    updateSession(
      id,
      (x) => void (x.commands = commands.filter((c) => !['desktop-mode', 'desktop-output-style'].includes(c.name))),
    );
}

/**
 * Back on a session this window already shows: the host may have moved on while it was away (a model edited in
 * Settings, a level picked in its terminal), so the few facts beside the transcript are read again. The
 * transcript itself is not re-sent: it only changes through events, which arrive on their own.
 */
/**
 * Rendered HTML a previous run saved for these replies, loaded before the transcript mounts so its
 * first render can use it. The lookup is bounded: a slow profile must not hold the session open.
 */
async function preloadMarkdownSnapshots(id: string, messages: AgentMessage[]) {
  if (typeof document === 'undefined') return;
  const texts: string[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content)
      if (block.type === 'text' && block.text && block.text.length >= 600) texts.push(block.text);
  }
  if (!texts.length) return;
  const keys = texts
    .map((text) => markdownSnapshotKey(text, id, getLocale()))
    .filter((key): key is string => key !== null);
  for (const [key, html] of await readMarkdownSnapshots(keys)) putMarkdownSnapshot(key, html);
}

async function revalidateSession(id: string) {
  const state = await call('sessions:state', id).catch(() => null);
  if (!state) return;
  updateSession(id, (v) => {
    if (!v.loaded) return;
    v.model = state.model;
    v.thinking = state.thinking;
    v.levels = state.levels;
    v.ctxPct = state.stats?.contextUsage?.percent ?? null;
    v.cacheRate = state.stats ? cacheHitRate(state.stats.tokens) : null;
    v.cost = state.stats?.cost ?? null;
  });
  // Skills, plugins and connectors changed since the session opened: the command list the composer offers follows.
  void loadCommands(id);
}

// ------------------------------------------------------------ sending

/** Reply to a passage of the conversation: it joins the composer as a card, with the reply typed in the popup. */
export function replyWith(sid: string, passage: string, comment = '') {
  const key = sessionDraftKey(sid);
  const added = drafts.addReference(key, {
    id: crypto.randomUUID(),
    kind: 'quote',
    path: '',
    text: passage.trim(),
    comment: comment.trim() || undefined,
  });
  if (!added) throw new Error(getDraft(key).errors.at(-1) ?? t('act.replyFailed'));
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[data-composer-input]')?.focus());
}

/** Quote a PR review thread into the composer, so the next message can answer or act on it. */
export function quotePrThread(thread: PrThread, note?: string) {
  const s = currentSession();
  if (!s) return;
  const key = sessionDraftKey(s.meta.id);
  const text = thread.comments.map((c) => `${c.author}: ${c.body}`).join('\n\n');
  const added = drafts.addReference(key, {
    id: crypto.randomUUID(),
    kind: 'comment',
    path: thread.path,
    text,
    ...(note ? { comment: note } : {}),
    ...(thread.line ? { startLine: thread.line, endLine: thread.line } : {}),
    side: thread.side,
  });
  if (!added) throw new Error(getDraft(key).errors.at(-1) ?? t('act.quoteFailed'));
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[data-composer-input]')?.focus());
}

/** Answer a PR review thread on the code host itself, then refresh the threads. */
export async function replyPrThread(threadId: string, body: string) {
  const id = currentSession()?.meta.id;
  if (!id) return;
  await call('sessions:prReply', id, threadId, body);
  await loadPrThreads(id);
}

export async function resolvePrThread(threadId: string, resolved: boolean) {
  const id = currentSession()?.meta.id;
  if (!id) return;
  await call('sessions:prResolve', id, threadId, resolved);
  await loadPrThreads(id);
}

const HELP = () => t('act.help', { mod: modKey });

async function slashCommand(s: SessionView | undefined, head: string, text: string): Promise<boolean> {
  const key = activeDraft()?.key;
  const clear = () => key && drafts.clear(key);
  if (head === '/model' || head === '/permissions') {
    clear();
    setApp((st) => void (st.menu = head === '/model' ? 'model' : 'mode'));
    return true;
  }
  if (head === '/reload') {
    if (!s) {
      toast.warning(t('act.startSessionFirst'));
      return true;
    }
    const id = s.meta.id;
    const revision = key ? getDraft(key).revision : null;
    updateSession(id, (v) => void (v.historyBusy = true));
    try {
      await call('sessions:reload', id);
      if (key && getDraft(key).revision === revision) clear();
    } catch (err) {
      fail(err);
    } finally {
      updateSession(id, (v) => void (v.historyBusy = false));
    }
    return true;
  }
  if (head === '/btw') {
    if (!s) {
      toast.warning(t('act.startSessionFirst'));
      return true;
    }
    clear();
    const question = text.trim().slice(head.length).trim();
    // Without a question it only opens the panel, with whatever passage is staged.
    if (question) askSide(s.meta.id, question).catch(fail);
    else showSide(s.meta.id).catch(fail);
    return true;
  }
  if (head === '/help') {
    clear();
    if (!s) {
      toast.warning(t('act.startSessionFirst'));
      return true;
    }
    const lines = [
      ...desktopCommands(),
      ...s.commands.map((c) => [`/${c.name}`, c.description || c.source] as [string, string]),
    ];
    pushItem(s.meta.id, {
      kind: 'text',
      key: newKey(),
      text: `### ${t('act.commands')}\n${lines.map(([k, d]) => `- \`${k}\` ${d}`).join('\n')}\n\n${HELP()}`,
      live: false,
    });
    return true;
  }
  if (!s || !['/clear', '/compact', '/context', '/export'].includes(head)) return false;
  clear();
  const id = s.meta.id;
  try {
    if (head === '/clear') {
      await call('sessions:newContext', id);
      updateSession(id, (x) => {
        x.items = [];
        x.lastTodos = [];
        x.ctxPct = 0;
        x.cacheRate = null;
        x.cost = 0;
      });
      // The fresh session still carries the system prompt and tools; show its real starting usage.
      void refreshStats(id);
    } else if (head === '/compact') {
      await compactSession(id, text.slice(head.length).trim() || undefined);
    } else if (head === '/context') {
      setApp((st) => void (st.menu = 'context'));
    } else if (head === '/export') {
      await exportHtml(id);
    }
  } catch (err) {
    fail(err);
  }
  return true;
}

/**
 * `!command`: runs in the shell the session's own commands use, so it starts where the model left that
 * shell; pi keeps the result in the conversation, so the next turn sees it.
 */
export async function runBash(id: string, command: string, excludeFromContext: boolean) {
  const key = newKey();
  /** Change the item this run owns; the store hands out the draft to write to. */
  const edit = (fn: (item: ItemOf<'bash'>) => void) =>
    setApp((st) => {
      const s = st.sessions[id];
      const found = s && findByKey(s, key);
      if (found?.kind === 'bash') fn(found);
    });
  setApp((st) => {
    const s = st.sessions[id];
    if (!s) return;
    push(
      s,
      { kind: 'bash', key, command, output: '', running: true, excluded: excludeFromContext, at: Date.now() },
      st.prefs.viewMode,
    );
  });
  try {
    // The output streams in as `bash_execution_update` events carrying this key; the result is final.
    const r = await call('sessions:bash', id, command, { excludeFromContext, id: key });
    edit((it) =>
      Object.assign(it, {
        running: false,
        output: r.output,
        exitCode: r.exitCode,
        cancelled: r.cancelled,
        truncated: r.truncated,
        fullOutputPath: r.fullOutputPath,
      }),
    );
  } catch (err) {
    edit((it) => {
      it.running = false;
      it.error = errText(err);
    });
  }
}

/** Compress the context sent to the model (/compact, or the context popover); the transcript is untouched. */
export async function compactSession(id: string, instructions?: string) {
  updateSession(id, (x) => {
    x.compacting = true;
    x.statusText = t('status.compacting');
  });
  try {
    await call('sessions:compact', id, instructions);
  } finally {
    // The compaction_end event does this too; this covers a host that never answered.
    updateSession(id, (x) => void (x.compacting = false));
    void refreshStats(id);
  }
}

/** A reopened transcript has only the latest summary; remember how many messages it stands in for. */
function markCompactionHistory(s: SessionView, hidden: number) {
  const card = s.items.findLast((i): i is ItemOf<'compaction'> => i.kind === 'compaction');
  if (card) card.hidden = hidden;
}

/** A reopened transcript has only the newest handoff card; remember what it replaced. */
function markHandoffHistory(s: SessionView, hidden: number) {
  const card = s.items.findLast((i): i is ItemOf<'handoff'> => i.kind === 'handoff');
  if (card) card.hidden = hidden;
}

/**
 * Show or hide the messages a checkpoint card stands in for, loading them from the session file when
 * the view does not hold them yet. Compaction and idle rebuilds keep their history the same way.
 */
async function toggleHiddenHistory(
  id: string,
  key: string,
  kind: 'compaction' | 'handoff',
  channel: 'sessions:compactedHistory' | 'sessions:handoffHistory',
) {
  const s = getApp().sessions[id];
  const card = findByKey(s, key);
  if (!card || card.kind !== kind || card.loading) return;
  const set = (patch: { open: boolean }) =>
    updateSession(id, (x) => {
      const c = findByKey(x, key);
      if (c?.kind === kind) Object.assign(c, patch);
    });
  // Once loaded (or when the live transcript still holds them), the items are already above the card.
  if (s.items.findIndex((i) => i.key === key) > 0 || card.open || !card.hidden) return set({ open: !card.open });
  const busy = (loading: boolean) =>
    updateSession(id, (x) => {
      const c = findByKey(x, key);
      if (c?.kind === kind) c.loading = loading;
    });
  busy(true);
  try {
    const messages = await call(channel, id);
    setApp((st) => {
      const x = st.sessions[id];
      const c = findByKey(x, key);
      if (c?.kind !== kind) return;
      const at = x.items.findIndex((i) => i.key === key);
      x.items.splice(at, 0, ...transcriptItems(x.meta, messages, st.prefs.viewMode));
      c.open = true;
      c.hidden = 0;
      c.loading = false;
    });
  } catch (err) {
    busy(false);
    fail(err);
  }
}

/** Show or hide the messages above a compaction card, loading them from the session file when needed. */
export function toggleCompactionHistory(id: string, key: string) {
  return toggleHiddenHistory(id, key, 'compaction', 'sessions:compactedHistory');
}

/** Show or hide the messages an idle rebuild dropped, the same way a compaction card does. */
export function toggleHandoffHistory(id: string, key: string) {
  return toggleHiddenHistory(id, key, 'handoff', 'sessions:handoffHistory');
}

/** Expand or collapse the summary of a compaction card. */
export function toggleCompactionSummary(id: string, key: string) {
  updateSession(id, (x) => {
    const card = findByKey(x, key);
    if (card?.kind === 'compaction') card.openSummary = !card.openSummary;
  });
}

function pushItem(id: string, item: Item) {
  setApp((st) => {
    const s = st.sessions[id];
    if (s) push(s, item, st.prefs.viewMode);
  });
}

/** Write the transcript to an HTML file and note the path in the conversation. */
export async function exportHtml(id: string) {
  try {
    const { path } = await call('sessions:exportHtml', id);
    pushItem(id, { kind: 'note', key: newKey(), text: t('act.exported', { path }) });
  } catch (err) {
    fail(err);
  }
}

function newSessionModelOptions({ prefs, models }: AppState) {
  const { model, effort, fastModels } = prefs;
  const fast =
    model && fastModels.includes(model) && models.some((m) => m.supportsFast && `${m.provider}/${m.id}` === model);
  return { model, thinking: effort, ...(fast ? { fastModel: model } : {}) };
}

async function createSession(firstPrompt: string, draftKey: string) {
  const st = getApp();
  const work = st.view === 'work';
  const knowledgeBaseIds = getDraft(draftKey).knowledgeBaseIds;
  // The Chat side's landing page starts a chat; the Work task page starts a task in its folder.
  const chat = work && st.welcomeKind !== 'work';
  const code = st.view === 'code';
  const project = st.prefs.project;
  setApp((x) => void (x.creating = { kind: 'draft', key: draftKey }));
  if (code && project) await ensureInteractiveProject(project);
  const meta = await call('sessions:create', {
    kind: chat ? 'chat' : work ? 'work' : 'code',
    projectPath: chat ? null : work ? st.prefs.workFolder || null : st.prefs.project,
    ...(code && project && sessionWorkspace(project, workspaceDefaults([project]))),
    title: firstPrompt.replace(/@\S+/g, '').trim().slice(0, 60) || 'New session',
    autoName: true,
    ...newSessionModelOptions(st),
    mode: st.prefs.mode,
    outputStyle: st.prefs.outputStyle,
    personaId: st.prefs.personaId,
    ...(knowledgeBaseIds.length > 0 ? { knowledgeBaseIds } : {}),
  });
  setApp((x) => {
    x.sessions[meta.id] ??= emptySession(meta);
    x.sessions[meta.id].meta = meta;
    x.sessions[meta.id].loaded = true;
    x.sessions[meta.id].model = st.prefs.model;
    x.sessions[meta.id].levels = st.levels;
    // The worktree and the agent come up in the background; the conversation opens straight away.
    x.sessions[meta.id].setup = [
      ...(meta.worktreeSetup
        ? [
            {
              id: 'worktree' as const,
              label: t('act.stepWorktree', { branch: meta.branch ?? '' }),
              state: 'running' as const,
            },
          ]
        : []),
      { id: 'agent', label: t('act.stepAgent'), state: meta.worktreeSetup ? 'pending' : 'running' },
    ];
  });
  const active = useDrafts.getState().active === draftKey;
  const show = active && getApp().creating?.key === draftKey;
  drafts.rekey(draftKey, sessionDraftKey(meta.id));
  if (show) {
    if (code) {
      setApp((x) => void (x.adopt = null));
      if (project) chooseBase(project, null);
    }
    void openSession(meta.id, true);
  } else if (active) {
    // The user left the preview (e.g. New again or Customize). Don't activate its session draft.
    activateDraftFor();
  }
  return meta;
}

/** Send the active draft: a prompt, a steer while running, or a queued follow-up. */
export async function send(queueOnly = false, origin: 'user' | 'action' = 'user') {
  const draft = activeDraft();
  if (!draft || draft.sending || getApp().creating?.kind === 'task') return;
  if (draft.preparing) return void toast.warning(t('act.waitAttachments'));
  const text = draft.text;
  const files = draft.attachments.slice();
  // An @ reference is only sent while its badge is still in the message: deleting the token removes the context.
  const references = draft.references.filter((reference) => !reference.token || text.includes(reference.token));
  let s = currentSession();
  if (s?.stopping || s?.historyBusy) return;
  // `!command` / `!!command`: the session's own shell, not the model. A running turn or compaction does
  // not matter here: the shell serializes whatever it is asked to run.
  const shell = bashCommand(text);
  if (shell) {
    if (!s) return void toast.warning(t('act.startSessionFirst'));
    if (files.length || references.length) return void toast.warning(t('act.bashNoAttach'));
    if (!shell.command) return void toast.warning(t('act.bashEmpty'));
    drafts.clear(draft.key);
    void runBash(s.meta.id, shell.command, shell.excludeFromContext);
    return;
  }
  if (!text.trim() && !files.length && !references.length) {
    if (s && (s.running || s.compacting || bashRunning(s))) void stop(s.meta.id);
    return;
  }
  if (s?.compacting) return void toast.warning(t('act.waitCompaction'));
  const head = text.trim().split(/\s+/)[0];
  // Commands the app handles itself (and pi's /skill) take no attachments; a skill may still carry @ context.
  if ((files.length || references.length) && (head === '/goal' || desktopCommands().some(([name]) => name === head)))
    return void toast.warning(t('act.slashNoAttach'));
  if (head.startsWith('/') && (await slashCommand(s, head, text))) return;

  const st = getApp();
  if (!s && st.view === 'code' && !st.prefs.project) return void toast.warning(t('act.pickProjectFirst'));
  let key = draft.key;
  drafts.lock(key, true);
  if (!s) {
    try {
      const meta = await createSession(text || files[0]?.name || 'Attachments', key);
      key = sessionDraftKey(meta.id);
      s = getApp().sessions[meta.id];
    } catch (err) {
      setApp((x) => {
        if (x.creating?.key === key) x.creating = null;
      });
      drafts.lock(key, false);
      return void drafts.error(key, err);
    }
  }
  const id = s!.meta.id;
  const epoch = s!.hostEpoch;
  const clientId = crypto.randomUUID();
  const submission = { text, attachments: files, references, clientId };
  const payload = { text: referencePrompt(text, references), attachments: files, clientId };
  let wire: string;
  try {
    wire = buildMessage(payload).message;
  } catch (err) {
    drafts.lock(key, false);
    return void drafts.error(key, err);
  }
  const wasRunning = !!getApp().sessions[id]?.running;
  const requestStartedAt = Date.now();
  // The transcript summary belongs to the new user turn, not to the previous answer.
  updateSession(id, startChangeTurn);
  const itemKey = newKey();
  const optimistic = !wasRunning && !text.startsWith('/');
  setApp((x) => {
    const v = x.sessions[id];
    if (!v) return;
    push(
      v,
      {
        kind: 'user',
        key: itemKey,
        text: payload.text,
        attachments: files,
        clientId,
        predictAfter: origin === 'user',
        submission,
        wire,
        queued: wasRunning,
        acknowledged: false,
      },
      x.prefs.viewMode,
    );
    v.pendingUser.push(itemKey);
    v.scrollRequest = itemKey;
    if (optimistic) {
      v.running = true;
      v.t0 = requestStartedAt;
      v.tokens = 0;
      v.streamTokens = 0;
      v.streamMs = 0;
      v.cur = null;
      v.statusText = t('status.thinking');
    }
  });
  const item = () => findByKey(getApp().sessions[id], itemKey) as (Item & { kind: 'user' }) | undefined;
  const removeUser = () =>
    updateSession(id, (v) => {
      v.pendingUser = v.pendingUser.filter((k) => k !== itemKey);
      v.items = v.items.filter((i) => i.key !== itemKey);
    });
  try {
    const r = await call('sessions:prompt', id, payload, queueOnly ? 'followUp' : 'steer', handoffDefaults(s!.meta));
    if (item()?.exited || getApp().sessions[id]?.hostEpoch !== epoch) {
      drafts.error(key, t('act.exitedUnconfirmed'));
      return;
    }
    updateSession(id, (v) => {
      const u = findByKey(v, itemKey);
      if (u?.kind === 'user') u.acknowledged = true;
    });
    drafts.clear(key);
    if (r.disposition === 'handled') {
      removeUser();
      if (optimistic) updateSession(id, (v) => void (v.running = false));
    }
  } catch (err) {
    const u = item();
    if (u?.delivered) drafts.clear(key);
    else if (u?.exited || getApp().sessions[id]?.hostEpoch !== epoch) drafts.error(key, t('act.exitedUnconfirmed'));
    else if (/exited|closed|timeout|timed out|terminated/i.test(errText(err))) {
      updateSession(id, (v) => {
        const x = findByKey(v, itemKey);
        if (x?.kind === 'user') Object.assign(x, { failed: true, queued: false });
      });
      drafts.error(key, t('act.unconfirmed'));
    } else {
      removeUser();
      drafts.error(key, err);
    }
    if (optimistic) updateSession(id, (v) => void (v.running = false));
  } finally {
    drafts.lock(key, false);
  }
}

/**
 * Send one of Pi-studio's own commands straight to a session. Unlike `send`, this neither reads nor
 * clears the user's draft: action buttons must not overwrite what the user is typing.
 */
export async function sendAction(id: string, text: string) {
  const s = getApp().sessions[id];
  if (!s || s.stopping || s.historyBusy) return;
  if (s.compacting) return void toast.warning(t('act.waitCompaction'));
  try {
    await call(
      'sessions:prompt',
      id,
      { text, attachments: [], clientId: crypto.randomUUID() },
      'steer',
      handoffDefaults(s.meta),
    );
  } catch (err) {
    fail(err);
  }
}

/** Stop the run (or an in-flight compaction); queued messages come back to the draft. */
export async function stop(id: string) {
  const s = getApp().sessions[id];
  if (!s || s.stopping || !(s.running || s.compacting || bashRunning(s))) return;
  const epoch = s.hostEpoch;
  updateSession(id, (v) => {
    v.stopping = true;
    v.statusText = t('act.stopping');
  });
  try {
    const q = await call('sessions:clearQueue', id);
    for (const wire of [...q.steering, ...q.followUp]) {
      if (decodePeerMessage(wire)) continue; // A cancelled peer delivery is not the user's draft.
      const decoded = decodeUserContent(wire);
      const typed = typedMessageText(wire);
      const v = getApp().sessions[id];
      const p = v?.pendingUser
        .map((k) => findByKey(v, k))
        .find(
          (i): i is Item & { kind: 'user' } =>
            i?.kind === 'user' &&
            (decoded.clientId ? i.clientId === decoded.clientId : typedMessageText(i.wire ?? i.text) === typed),
        );
      const snapshot = p?.submission ?? {
        text: typedText(decoded.text),
        attachments: decoded.attachments.filter((a): a is any => a.kind === 'file' || !!(a as any).data),
      };
      if (p)
        updateSession(id, (x) => {
          x.pendingUser = x.pendingUser.filter((k) => k !== p.key);
          x.items = x.items.filter((i) => i.key !== p.key);
        });
      drafts.recover(sessionDraftKey(id), snapshot);
    }
    if (getApp().sessions[id]?.hostEpoch === epoch) await call('sessions:abort', id);
  } catch (err) {
    if (getApp().sessions[id]?.hostEpoch === epoch) fail(err);
  } finally {
    updateSession(id, (v) => void (v.stopping = false));
  }
}

// ------------------------------------------------------------ questions

export function answerUi(id: string, itemKey: string, response: UiResponse, label: string) {
  const s = getApp().sessions[id];
  const item = findByKey(s, itemKey);
  if (!item || !('requestId' in item) || !item.requestId) return;
  const requestId = item.requestId;
  updateSession(id, (v) => {
    resolveUi(v, requestId, label);
    const resolved = findByKey(v, itemKey);
    if (resolved?.kind === 'ask' && response.answers) resolved.answers = response.answers;
  });
  call('sessions:respond', id, requestId, response).catch(fail);
}

// ------------------------------------------------------------ session settings

export function setPermMode(mode: PermissionMode) {
  const s = currentSession();
  if (s) {
    updateSession(s.meta.id, (v) => void (v.meta.mode = mode));
    call('sessions:setMode', s.meta.id, mode).catch(fail);
  } else setPref('mode', mode);
}
export function cycleMode() {
  const s = currentSession();
  const cur = s?.meta.mode ?? getApp().prefs.mode;
  const i = MODES.findIndex((m) => m.id === cur);
  setPermMode(MODES[(i + 1) % MODES.length].id);
}

export function setViewMode(view: ViewMode) {
  setPref('viewMode', view);
  setApp((st) => {
    for (const s of Object.values(st.sessions)) applyViewMode(s, view);
  });
}
export function cycleViewMode() {
  const s = currentSession();
  const modes = VIEW_MODES.filter((m) => m.id !== 'thinking' || hasThinking(s));
  const at = modes.findIndex((m) => m.id === getApp().prefs.viewMode);
  setViewMode((modes[at + 1] ?? modes[0]).id);
}

export function setOutputStyle(style: OutputStyle) {
  setPref('outputStyle', style);
  const s = currentSession();
  if (s) {
    updateSession(s.meta.id, (v) => void (v.meta.outputStyle = style));
    call('sessions:setStyle', s.meta.id, style).catch(fail);
  }
}

/** The card this session speaks as; the host reads it again on the next message. */
export async function setSessionPersona(id: string, personaId: string | null) {
  try {
    const meta = await call('sessions:update', id, { personaId });
    updateSession(id, (v) => void (v.meta = meta));
  } catch (err) {
    fail(err);
  }
}

export async function chooseModel(id: string) {
  const s = currentSession();
  if (s) {
    try {
      const r = await call('sessions:setModel', s.meta.id, id);
      updateSession(s.meta.id, (v) => {
        v.model = id;
        v.levels = r.levels;
        v.thinking = r.thinking;
      });
      // A new model may have another context window: the percentage must follow it right away.
      void refreshStats(s.meta.id);
    } catch (err) {
      fail(err);
    }
    return;
  }
  setPref('model', id);
  const levels = await call('models:levels', id).catch(() => []);
  setApp((st) => void (st.levels = levels));
}

export async function setSessionFast(id: string, model: string, enabled: boolean) {
  try {
    // The host broadcasts session metadata so all open windows see the same setting.
    await call('sessions:setFast', id, model, enabled);
    rememberFast(model, enabled);
  } catch (err) {
    fail(err);
  }
}

export async function chooseEffort(level: ThinkingLevel) {
  const s = currentSession();
  if (s) {
    try {
      await call('sessions:setThinking', s.meta.id, level);
      updateSession(s.meta.id, (v) => void (v.thinking = level));
    } catch (err) {
      fail(err);
    }
  } else setPref('effort', level);
}

/** Rename a session to a title the user typed in place; the host locks it against auto-naming. */
export async function setSessionTitle(id: string, title: string) {
  try {
    const meta = await call('sessions:update', id, { title });
    updateSession(id, (v) => void (v.meta = meta));
  } catch (err) {
    fail(err);
  }
}

/** The host publishes the new metadata to every window. */
export async function setSessionAutoUpdateMetadata(id: string, enabled: boolean) {
  try {
    await call('sessions:update', id, { autoUpdateMetadata: enabled });
  } catch (err) {
    fail(err);
  }
}

export async function setSessionPinned(id: string, pinned: boolean) {
  try {
    const meta = await call('sessions:update', id, { pinned });
    updateSession(id, (v) => void (v.meta = meta));
  } catch (err) {
    fail(err);
  }
}

/** How long a row takes to slide out and collapse; keep in sync with SessionRow's transition classes. */
const ARCHIVE_LEAVE_MS = 300;

function archiveLeaveDelay(): Promise<void> {
  if (prefersReducedMotion()) return Promise.resolve();
  return new Promise((resolve) => window.setTimeout(resolve, ARCHIVE_LEAVE_MS));
}

/** Archive keeps the conversation and any worktree on disk; the sidebar just stops listing it. */
export async function archiveSession(id: string, quiet = false) {
  const s = getApp().sessions[id];
  if (!s || s.meta.archived || getApp().exitingSessions[id]) return;
  // Let the row slide left and the rows below move up before the session disappears from the list.
  // The host only archives after the leave animation, so its meta event cannot cut the row short.
  setApp((st) => void (st.exitingSessions[id] = true));
  try {
    await archiveLeaveDelay();
    await call('sessions:archive', id);
    updateSession(id, (v) => {
      v.meta.archived = true;
      v.loaded = false;
      v.running = false;
      v.compacting = false;
      v.setup = null;
    });
    if (getApp().current === id) showWelcome();
    if (!quiet)
      toast(t('act.archived', { title: s.meta.title }), {
        action: { label: t('act.undo'), onClick: () => void unarchiveSession(id) },
      });
  } catch (err) {
    fail(err);
  } finally {
    setApp((st) => void delete st.exitingSessions[id]);
  }
}

export async function unarchiveSession(id: string) {
  try {
    const meta = await call('sessions:unarchive', id);
    updateSession(id, (v) => void (v.meta = meta));
  } catch (err) {
    fail(err);
  }
}

/** Several at once: one toast, one undo. */
export async function archiveSessions(ids: string[]) {
  if (ids.length < 2) return void (ids[0] && archiveSession(ids[0]));
  const { sessions, exitingSessions } = getApp();
  const done = ids.filter((id) => sessions[id] && !sessions[id].meta.archived && !exitingSessions[id]);
  await Promise.all(done.map((id) => archiveSession(id, true)));
  toast(t('act.archivedMany', { n: done.length }), {
    action: { label: t('act.undo'), onClick: () => void Promise.all(done.map(unarchiveSession)) },
  });
}

export async function pinSessions(ids: string[], pinned: boolean) {
  await Promise.all(ids.map((id) => setSessionPinned(id, pinned)));
}

/** Forget a session: the sidebar, its conversation file and the worktree Pi-studio made for it. */
function dropSession(id: string) {
  if (getApp().current === id) showWelcome();
  forgetPanels(id);
  forgetScroll(id);
  fileRequests.delete(id);
  drafts.forget(sessionDraftKey(id));
  setApp((st) => {
    delete st.sessions[id];
    for (const view of ['code', 'work'] as const) if (st.lastByView[view] === id) st.lastByView[view] = null;
  });
}

export async function deleteSession(id: string) {
  const s = getApp().sessions[id];
  if (!s) return;
  try {
    const lost = await call('sessions:inspect', id);
    const lines = [t('act.deleteLine')];
    if (lost.worktree) {
      lines.push(t('act.deleteWorktree', { path: lost.worktree }));
      if (lost.dirty) lines.push(t('act.deleteDirty', { n: lost.dirty }));
      if (lost.unpushed) lines.push(t('act.deleteUnpushed', { branch: lost.branch ?? '', n: lost.unpushed }));
    }
    if (
      !(await dialogs.confirm(t('act.deleteTitle', { title: s.meta.title }), lines.join('\n'), t('act.delete'), true))
    )
      return;
    const removed = await call('sessions:remove', id);
    dropSession(id);
    if (removed.branchKept) toast(t('act.branchKept', { branch: removed.branchKept }));
  } catch (err) {
    fail(err);
  }
}

export async function deleteSessions(ids: string[]) {
  if (ids.length < 2) return void (ids[0] && deleteSession(ids[0]));
  try {
    const lost = await Promise.all(ids.map((id) => call('sessions:inspect', id)));
    const lines = [t('act.deleteLine')];
    const trees = lost.filter((l) => l.worktree).length;
    const dirty = lost.reduce((n, l) => n + (l.dirty || 0), 0);
    if (trees) lines.push(t('act.deleteWorktrees', { n: trees }));
    if (dirty) lines.push(t('act.deleteDirty', { n: dirty }));
    if (!(await dialogs.confirm(t('act.deleteManyTitle', { n: ids.length }), lines.join('\n'), t('act.delete'), true)))
      return;
    for (const id of ids) {
      const removed = await call('sessions:remove', id);
      dropSession(id);
      if (removed.branchKept) toast(t('act.branchKept', { branch: removed.branchKept }));
    }
  } catch (err) {
    fail(err);
  }
}

/** `restoreDraft: false` leaves the message's text out of the new composer (forking at a turn's end, not at a message of the user). */
export async function userMessageAction(id: string, entryId: string, action: 'rewind' | 'fork', restoreDraft = true) {
  const s = getApp().sessions[id];
  if (!s || s.running || s.historyBusy || hasPendingUser(s)) return;
  updateSession(id, (view) => void (view.historyBusy = true));
  try {
    const result = await call('sessions:messageAction', id, entryId, action);
    const { session, draft } = result;
    setApp((st) => {
      const target = (st.sessions[session.meta.id] ??= emptySession(session.meta));
      target.meta = session.meta;
      replay(target, session.messages, st.prefs.viewMode, session.isStreaming);
      markCompactionHistory(target, session.hiddenMessages);
      target.loaded = true;
      target.running = session.isStreaming;
      target.model = session.model;
      target.thinking = session.thinking;
      target.levels = session.levels;
      target.ctxPct = session.stats?.contextUsage?.percent ?? null;
      target.cacheRate = session.stats ? cacheHitRate(session.stats.tokens) : null;
      target.cost = session.stats?.cost ?? null;
      if (session.streamingMessage && session.isStreaming)
        resumeStream(target, session.streamingMessage, st.prefs.viewMode);
    });
    const attachments = restoreDraft
      ? draft.attachments.filter(
          (attachment): attachment is Attachment => attachment.kind === 'file' || typeof attachment.data === 'string',
        )
      : [];
    if (restoreDraft)
      drafts.recover(sessionDraftKey(session.meta.id), {
        text: typedText(draft.text),
        attachments,
        label: t(action === 'rewind' ? 'act.rewoundMessage' : 'act.branchStart'),
      });
    if (restoreDraft && draft.notice) drafts.error(sessionDraftKey(session.meta.id), draft.notice);
    if (session.meta.kind === 'code') {
      void loadChanges(session.meta.id);
      if (action === 'rewind') void refreshFiles(session.meta.id, true);
    }
    // Navigate only if the user has stayed on the source session during the request.
    if (getApp().current === id) await openSession(session.meta.id);
  } catch (err) {
    fail(err);
  } finally {
    updateSession(id, (view) => void (view.historyBusy = false));
  }
}

export async function forkSession(id: string) {
  try {
    await call('sessions:clone', id);
  } catch (err) {
    fail(err);
  }
}

// ------------------------------------------------------------ panels, files, git

export function selectWorkspaceTab(id: string, tab: WorkspaceTab) {
  const s = getApp().sessions[id];
  if (!s || !openWorkspaceTabs(s, canTerminal).includes(tab)) return;
  updateSession(id, (v) => activateWorkspaceTab(v, tab));
  writeWorkspaceTab(id, tab);
}

export function reorderWorkspaceTab(id: string, tab: WorkspaceTab, target: WorkspaceTab, edge: WorkspaceTabEdge) {
  let moved = false;
  updateSession(id, (s) => {
    moved = moveWorkspaceTab(s, canTerminal, tab, target, edge);
  });
  if (moved) writeWorkspaceTabOrder(id, getApp().sessions[id].workspaceTabOrder);
}

/** Chat has no workspace, so the panels and session info have nowhere to go. */
const isChat = (id: string) => getApp().sessions[id]?.meta.kind === 'chat';

export function toggleSessionInfo(id: string, open: boolean) {
  if (isChat(id)) return;
  updateSession(id, (s) => {
    if (open) {
      s.sessionInfoOpen = true;
      activateWorkspaceTab(s, 'sessionInfo');
    } else closeWorkspaceTab(s, 'sessionInfo', canTerminal, () => void (s.sessionInfoOpen = false));
  });
}

export function togglePanel(id: string, panel: keyof Panels, open?: boolean) {
  const previous = getApp().sessions[id];
  if (!previous || previous.meta.kind === 'chat') return;
  const active = selectedWorkspaceTab(previous, openWorkspaceTabs(previous, canTerminal));
  const show = open ?? (previous.workspaceHidden || active !== panel);
  updateSession(id, (v) => {
    if (show) {
      v.panels[panel] = true;
      activateWorkspaceTab(v, panel);
    } else
      closeWorkspaceTab(v, panel, canTerminal, () => {
        v.panels[panel] = false;
        if (panel === 'files') {
          v.fileTabs = [];
          v.fileDetail = null;
        }
      });
  });
  const s = getApp().sessions[id];
  writePanels(id, s.panels);
  writeWorkspaceTab(id, s.activeTab);
  if (panel === 'diff' && show) {
    void loadChanges(id);
    void loadPrThreads(id);
  }
  if (panel === 'files' && show) void loadFiles(id, true);
}

export function openNewWorkspaceTab(id: string) {
  if (isChat(id)) return;
  updateSession(id, (s) => {
    s.workspaceNewOpen = true;
    activateWorkspaceTab(s, 'new');
  });
}

export function closeNewWorkspaceTab(id: string) {
  updateSession(id, (s) => closeWorkspaceTab(s, 'new', canTerminal, () => void (s.workspaceNewOpen = false)));
}

export function openWorkspaceResource(
  id: string,
  target: { kind: 'file'; detail: FileDetail } | { kind: 'web'; url: string },
) {
  updateSession(id, (s) => {
    if (!s.workspaceNewOpen) return;
    const existing = s.workspaceResources.find((resource) =>
      target.kind === 'web'
        ? resource.kind === 'web' && resource.url === target.url
        : resource.kind === 'file' && resource.detail.path === target.detail.path,
    );
    const resource: WorkspaceResource = existing ?? { ...target, id: `resource:${crypto.randomUUID()}` };
    if (!existing) {
      s.workspaceResources.push(resource);
      s.workspaceTabOrder = s.workspaceTabOrder.map((tab) => (tab === 'new' ? resource.id : tab));
    }
    if (s.activeTab === 'new') s.activeTab = resource.id;
    closeWorkspaceTab(s, 'new', canTerminal, () => void (s.workspaceNewOpen = false));
  });
}

/** Link clicks don't go through the workspace's new-tab form or consume an open draft there. */
export async function openConversationLink(href: string, sid?: string, inSystemBrowser = false) {
  const url = workspaceHttpUrl(href);
  if (!url) return;
  const app = getApp();
  if (
    !sid ||
    app.current !== sid ||
    !app.sessions[sid] ||
    inSystemBrowser ||
    app.settings.sessionLinkBrowser === 'system'
  ) {
    await call('app:openExternal', url);
    return;
  }
  updateSession(sid, (s) => {
    const existing = s.workspaceResources.find((resource) => resource.kind === 'web' && resource.url === url);
    if (existing) {
      activateWorkspaceTab(s, existing.id);
      return;
    }
    const resource: WorkspaceResource = { id: `resource:${crypto.randomUUID()}`, kind: 'web', url };
    s.workspaceResources.push(resource);
    activateWorkspaceTab(s, resource.id);
  });
}

/** A guest may request a new tab only while its own page is in the foreground. */
export function openWorkspaceWebLink(id: string, partition: string, href: string, background: boolean) {
  const url = workspaceHttpUrl(href);
  if (!url || getApp().current !== id) return;
  updateSession(id, (s) => {
    if (s.workspaceHidden) return;
    const tabs = openWorkspaceTabs(s, canTerminal);
    const active = selectedWorkspaceTab(s, tabs);
    const source = s.workspaceResources.find((resource) => resource.id === active && resource.kind === 'web');
    if (!source || workspaceWebPartition(source.id) !== partition) return;
    const resource: WorkspaceResource = { id: `resource:${crypto.randomUUID()}`, kind: 'web', url };
    s.workspaceResources.push(resource);
    tabs.splice(tabs.indexOf(source.id) + 1, 0, resource.id);
    s.workspaceTabOrder = [...tabs, ...s.workspaceTabOrder.filter((tab) => !tabs.includes(tab))];
    if (!background) activateWorkspaceTab(s, resource.id);
  });
}

export function openWorkspaceArtifact(sid: string, artifactId: string, title: string) {
  updateSession(sid, (s) => {
    const existing = s.workspaceResources.find(
      (resource) => resource.kind === 'artifact' && resource.artifactId === artifactId,
    );
    const resource: WorkspaceResource = existing ?? {
      id: `resource:${crypto.randomUUID()}`,
      kind: 'artifact',
      artifactId,
      title,
    };
    if (!existing) s.workspaceResources.push(resource);
    activateWorkspaceTab(s, resource.id);
  });
}

export function syncBrowserTaskTab(sid: string, task: BrowserTaskView | null) {
  updateSession(sid, (s) => {
    const previous = s.workspaceResources.find((resource) => resource.kind === 'browser-task');
    if (previous && (!task || task.id !== previous.task.id)) {
      closeWorkspaceTab(s, previous.id, canTerminal, () => {
        s.workspaceResources = s.workspaceResources.filter((resource) => resource.id !== previous.id);
      });
    }
    if (!task) return;
    const current = s.workspaceResources.find((resource) => resource.kind === 'browser-task');
    if (current) {
      if (task.phase === 'paused' && current.task.phase !== 'paused') activateWorkspaceTab(s, current.id);
      current.task = task;
    } else {
      const id = `resource:${task.id}` as const;
      s.workspaceResources.push({ id, kind: 'browser-task', task });
      activateWorkspaceTab(s, id);
    }
  });
}

export function closeWorkspaceResource(id: string, tab: WorkspaceResourceId) {
  const resource = getApp().sessions[id]?.workspaceResources.find((item) => item.id === tab);
  if (resource?.kind === 'browser-task') {
    void call('browser-task:decide', id, resource.task.id, 'cancel').catch(fail);
    return;
  }
  updateSession(id, (s) =>
    closeWorkspaceTab(s, tab, canTerminal, () => {
      s.workspaceResources = s.workspaceResources.filter((resource) => resource.id !== tab);
    }),
  );
}

export function toggleWorkspaceVisibility(id: string) {
  updateSession(id, (v) => void (v.workspaceHidden = !v.workspaceHidden));
}

export function toggleWorkspaceExpanded(id: string) {
  updateSession(id, (v) => void (v.workspaceExpanded = !v.workspaceExpanded));
}

export function closeDetail(id: string) {
  updateSession(id, (v) => closeWorkspaceTab(v, 'detail', canTerminal, () => void (v.detail = null)));
  writeWorkspaceTab(id, getApp().sessions[id]?.activeTab ?? null);
}

function showDetail(s: SessionView, detail: Detail) {
  s.detail = detail;
  activateWorkspaceTab(s, 'detail');
}
export function openPlan(id: string, key: string) {
  updateSession(id, (v) => showDetail(v, { type: 'plan', key }));
}
/** Open the summary a compression line stands for in the right-side panel. */
export function openCompressionSummary(id: string, key: string) {
  updateSession(id, (v) => showDetail(v, { type: 'compression', key }));
}
export function openAgent(id: string, toolCallId: string) {
  updateSession(id, (v) => showDetail(v, { type: 'agent', toolCallId }));
}

/** Stop one background subagent; the turn goes on without its report. */
export async function stopTask(id: string, toolCallId: string) {
  try {
    if (!(await call('sessions:stopTask', id, toolCallId))) toast.warning(t('act.taskFinished'));
  } catch (err) {
    fail(err);
  }
}

/** Stop every running background task of the session; a running model turn is left alone. */
export async function stopTasks(id: string) {
  try {
    if (!(await call('sessions:stopTasks', id))) toast.warning(t('act.noRunningTasks'));
  } catch (err) {
    fail(err);
  }
}

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const MEDIA_FILE = /\.(mp3|wav|m4a|aac|ogg|opus|flac|mp4|m4v|webm|mov)$/i;

function setFileDetail(s: SessionView, detail: FileDetail) {
  if (s.meta.kind === 'work') s.detail = detail;
  else s.fileDetail = detail;
}

const fileRequests = new Map<string, number>();
/**
 * Show the current contents of a session file in the detail panel, at a line.
 * Images show as images; `fallbackImage` (what a read tool returned) covers files outside the session.
 * The file takes a tab of the Files card: the preview tab if nobody pinned it, else a new one (`pin` keeps it).
 */
/** A local path the user clicked: its folder, or the system's open-with on Ctrl/Cmd+click. */
export async function openLocalPath(path: string, how: 'folder' | 'with') {
  try {
    await call('app:openLocalPath', path, how);
  } catch {
    toast.error(t('md.openPathFailed', { path }));
  }
}

export async function openFileRef(path: string, line?: number, fallbackImage?: string, pin = false) {
  const s = currentSession();
  if (!s) return;
  const id = s.meta.id;
  const rel = relPath(s.meta.cwd, path);
  const request = (fileRequests.get(id) ?? 0) + 1;
  fileRequests.set(id, request);
  const target = positiveLine(line);
  updateSession(id, (v) => {
    const loading: FileDetail = { type: 'file', path: rel, line: target, loading: true };
    if (v.meta.kind === 'work') return showDetail(v, loading);
    v.fileDetail = loading;
    const known = v.fileTabs.find((t) => t.path === rel);
    if (known) known.pinned ||= pin;
    else {
      const preview = pin ? -1 : v.fileTabs.findIndex((t) => !t.pinned);
      if (preview >= 0) v.fileTabs[preview] = { path: rel, pinned: false };
      else v.fileTabs.push({ path: rel, pinned: pin });
    }
  });
  // The preview lives in the Files card (a Work session has no such card and shows it on its own).
  if (s.meta.kind !== 'work') togglePanel(id, 'files', true);
  const stillShowing = () => {
    const session = getApp().sessions[id];
    const d = session?.meta.kind === 'work' ? session.detail : session?.fileDetail;
    return request === fileRequests.get(id) && d?.type === 'file' && d.path === rel;
  };
  const detail = await readFileDetail(id, rel, target, fallbackImage);
  if (stillShowing()) updateSession(id, (v) => setFileDetail(v, detail));
}

async function readFileDetail(id: string, path: string, line: number, fallbackImage?: string): Promise<FileDetail> {
  const detail: FileDetail = { type: 'file', path, line, loading: false };
  try {
    if (IMAGE_FILE.test(path) || fallbackImage) {
      detail.image = (await call('sessions:readImage', id, path).catch(() => null))?.src ?? fallbackImage ?? null;
    } else if (MEDIA_FILE.test(path)) {
      const media = await call('sessions:readMedia', id, path).catch(() => null);
      detail.media = media && { kind: media.kind, src: media.src };
    } else detail.text = await call('sessions:readFile', id, path);
  } catch (err) {
    detail.error = errText(err);
  }
  return detail;
}
/** Keep a previewed file's tab (a double click on the tab or the file). */
export function pinFileTab(id: string, path: string) {
  updateSession(id, (v) => {
    const tab = v.fileTabs.find((t) => t.path === path);
    if (tab) tab.pinned = true;
  });
}

/** Close a tab; if it was showing, the neighbour takes over, or the card goes back to its empty state. */
export function closeFileTab(id: string, path: string) {
  const s = getApp().sessions[id];
  const at = s?.fileTabs.findIndex((t) => t.path === path) ?? -1;
  if (!s || at < 0) return;
  const next = s.fileTabs[at + 1] ?? s.fileTabs[at - 1];
  const showing = s.fileDetail?.path === path;
  updateSession(id, (v) => {
    v.fileTabs.splice(at, 1);
    if (showing && !next) v.fileDetail = null;
  });
  if (showing && next) void openFileRef(next.path);
}

/** Ctrl/Cmd+Shift+F: the Files card opens with its find bar on this scope (a card already open is told by event). */
export const findTarget = { scope: null as 'file' | 'all' | null };
export const FIND_EVENT = 'pi:find';
export function requestFind(scope: 'file' | 'all') {
  const s = currentSession();
  if (!s || s.meta.kind === 'work') return;
  findTarget.scope = scope;
  const open = s.panels.files;
  togglePanel(s.meta.id, 'files', true);
  if (open) window.dispatchEvent(new Event(FIND_EVENT));
}

/** Open the Diff panel scrolled to one file, or to the first PR review thread (`thread`). */
export const diffTarget = {
  path: null as string | null,
  line: undefined as number | undefined,
  side: undefined as 'additions' | 'deletions' | undefined,
  thread: false,
  seq: 0,
};
function requestDiff(id: string) {
  updateSession(id, (v) => void (v.diffRequest += 1));
}
export function openDiffRef(path: string, line?: number, side?: 'old' | 'new' | 'mixed') {
  const s = currentSession();
  if (!s) return;
  diffTarget.path = relPath(s.meta.cwd, path);
  diffTarget.line = positiveLine(line);
  diffTarget.side = side === 'old' ? 'deletions' : 'additions';
  diffTarget.seq++;
  requestDiff(s.meta.id);
  togglePanel(s.meta.id, 'diff', true);
}
/** A card of a sent message: go to what it refers to. `quoted` is the transcript item a reply points at. */
export function openContextReference(reference: ContextReference, quoted: string | null) {
  if (reference.kind === 'recording') {
    showMinutes();
    if (reference.recordingId) {
      setSelectedMinutes(reference.recordingId);
      setMinutesScreen('detail');
    }
  } else if (reference.kind === 'quote') {
    if (!quoted || !revealItem(quoted, reference.text)) toast.info(t('act.quoteGone'));
  } else if (reference.directory) toast.info(t('act.folderNoPreview'));
  else if (reference.side) openDiffRef(reference.path, reference.startLine, reference.side);
  else void openFileRef(reference.path, reference.startLine);
}
/** The PR bar's size chip: just show the diff. */
export function openDiffPanel() {
  const s = currentSession();
  if (s) togglePanel(s.meta.id, 'diff', true);
}
/** The PR bar's comment chip: land on the first review comment in the diff, focused and flashing. */
export async function openPrComments() {
  const s = currentSession();
  if (!s) return;
  const id = s.meta.id;
  await loadPrThreads(id);
  const now = getApp().sessions[id];
  if (!now?.prThreads.length) {
    // Conversation comments and review summaries have no line in the diff: GitHub is where they live.
    if (now?.pr) void call('app:openExternal', now.pr.url);
    return;
  }
  diffTarget.thread = true;
  diffTarget.seq++;
  requestDiff(id);
  togglePanel(id, 'diff', true);
}

const threadCacheKey = (id: string) => `pi.prThreads.${id}`;
function readThreadCache(id: string): PrThread[] {
  try {
    const cached = JSON.parse(localStorage.getItem(threadCacheKey(id)) ?? '[]');
    return Array.isArray(cached) ? cached : [];
  } catch {
    return [];
  }
}

/** Stale-while-revalidate: the last known threads show at once, the forge answers in the background. */
export async function loadPrThreads(id: string) {
  const s = getApp().sessions[id];
  if (!s || isWork(s) || !s.pr) return;
  if (!s.prThreads.length) {
    const cached = readThreadCache(id);
    if (cached.length) updateSession(id, (v) => void (v.prThreads = cached));
  }
  try {
    const prThreads = await call('sessions:prThreads', id);
    updateSession(id, (v) => {
      if (JSON.stringify(v.prThreads) !== JSON.stringify(prThreads)) v.prThreads = prThreads;
    });
    try {
      localStorage.setItem(threadCacheKey(id), JSON.stringify(prThreads));
    } catch {
      /* storage full or blocked */
    }
  } catch {
    // Without gh the diff keeps whatever it last knew.
  }
}

/** Files the model listed or wrote and then deleted leave the Files list. */
async function pruneOutputs(id: string) {
  const paths = getApp().sessions[id]?.outputs.map((o) => o.path) ?? [];
  if (!paths.length) return;
  try {
    const alive = new Set(await call('sessions:existing', id, paths));
    updateSession(id, (v) => {
      v.outputs = v.outputs.filter((o) => alive.has(o.path));
      v.turnOutputs = v.turnOutputs.filter((o) => alive.has(o.path));
      v.turnChanges = v.turnChanges.filter((change) => alive.has(change.path));
      v.sessionChanges = v.sessionChanges.filter((change) => alive.has(change.path));
    });
  } catch {
    // Keep the list as it is when the check fails.
  }
}

const changeTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleChanges(id: string) {
  clearTimeout(changeTimers.get(id));
  changeTimers.set(
    id,
    setTimeout(() => {
      changeTimers.delete(id);
      void loadChanges(id);
      void refreshFiles(id, true);
    }, 250),
  );
}
const changesKey = (files: ChangedFile[]) =>
  files.map((f) => `${f.path}:${f.status}:${f.add}:${f.del}:${f.binary}:${f.rev}`).join('\n');
export async function loadChanges(id: string) {
  const s = getApp().sessions[id];
  if (!s || isWork(s)) return;
  try {
    const { files, state } = await call('sessions:changes', id);
    updateSession(id, (v) => {
      // Panels are the user's: a new change must not rearrange their workspace.
      // An unchanged listing keeps its identity, so the diff on screen (open comments, selections) is left alone.
      if (changesKey(v.changes) !== changesKey(files)) v.changes = files;
      v.changesVersion++;
      if (JSON.stringify(v.gitState) !== JSON.stringify(state)) v.gitState = state;
    });
  } catch {
    // The diff panel simply keeps its previous contents when a refresh fails.
  }
}

/** Measure the session's diff from another branch, then re-read it. */
export async function setDiffBase(id: string, ref: string) {
  try {
    await call('sessions:setBase', id, ref);
    await loadChanges(id);
  } catch (err) {
    fail(err);
  }
}

const fileListRequests = new Map<string, symbol>();
export async function loadFiles(id: string, force = false, quiet = false) {
  const s = getApp().sessions[id];
  if (!s || (s.files && !force)) return;
  const request = Symbol();
  fileListRequests.set(id, request);
  try {
    const files = await call('sessions:files', id);
    if (fileListRequests.get(id) !== request) return;
    updateSession(id, (v) => {
      if (v.files?.length !== files.length || files.some((path, i) => path !== v.files?.[i])) v.files = files;
    });
  } catch (err) {
    if (!quiet && fileListRequests.get(id) === request) fail(err);
  } finally {
    if (fileListRequests.get(id) === request) fileListRequests.delete(id);
  }
}

const previewRefreshes = new WeakMap<FileDetail, symbol>();

/** Re-read the Files tab without reopening the preview, moving tabs, or jumping to a line. */
export async function refreshFiles(id: string, quiet = false) {
  const s = getApp().sessions[id];
  if (!s?.panels.files || isWork(s)) return;
  const listing = loadFiles(id, true, quiet);
  const shown = s.fileDetail;
  if (shown && !shown.loading) {
    const request = Symbol();
    previewRefreshes.set(shown, request);
    const next = await readFileDetail(
      id,
      shown.path,
      shown.line,
      !IMAGE_FILE.test(shown.path) ? (shown.image ?? undefined) : undefined,
    );
    // The user may have opened another file (even the same path again) while this read was pending.
    if (
      previewRefreshes.get(shown) === request &&
      getApp().sessions[id]?.fileDetail === shown &&
      (next.text !== shown.text ||
        next.image !== shown.image ||
        next.error !== shown.error ||
        next.media?.kind !== shown.media?.kind ||
        next.media?.src !== shown.media?.src)
    ) {
      updateSession(id, (v) => void (v.fileDetail = next));
    }
  }
  await listing;
}

const statsRequests = new Map<string, number>();

export async function refreshStats(id: string) {
  const request = (statsRequests.get(id) ?? 0) + 1;
  statsRequests.set(id, request);
  try {
    const st = await call('sessions:stats', id);
    // Several messages can finish while a stats request is in flight; keep only the newest answer.
    if (statsRequests.get(id) !== request) return;
    const pct = st?.contextUsage?.percent;
    const rate = st ? cacheHitRate(st.tokens) : null;
    updateSession(id, (v) => {
      if (pct != null) v.ctxPct = pct;
      if (rate != null) v.cacheRate = rate;
      if (st) v.cost = st.cost;
    });
  } catch {
    // Context usage is cosmetic; keep the last known figures.
  } finally {
    if (statsRequests.get(id) === request) statsRequests.delete(id);
  }
}

/** The CI panel's switches; the host's PR watcher picks them up and does the rest. */
export async function setPrAuto(id: string, patch: { fixCi?: boolean; merge?: boolean }) {
  try {
    const meta = await call('sessions:update', id, { prAuto: patch });
    updateSession(id, (v) => void (v.meta = meta));
  } catch (err) {
    fail(err);
  }
}

// ------------------------------------------------------------ projects and folders

export function selectProject(path: string) {
  setPref('project', path);
  // An adopted worktree belongs to the project it came with.
  if (getApp().adopt && getApp().adopt!.mainRoot !== path) setApp((st) => void (st.adopt = null));
  if (!getApp().current) activateDraftFor();
}

/** Pick a folder on the remote host: there is no native dialog for another machine, so walk its folders. */
async function pickRemoteFolder(title?: string): Promise<string | null> {
  const host = getApp().remote?.name ?? t('act.remote');
  let listing = await call('remote:browse');
  for (;;) {
    const options = [
      { label: t('act.pickThisFolder'), hint: listing.path },
      { label: t('act.typePath'), hint: t('act.typePathHint', { host }) },
      ...(listing.parent ? [{ label: t('act.up'), hint: listing.parent }] : []),
      ...listing.dirs.map((d) => ({ label: `${d.name}/` })),
    ];
    const choice = await dialogs.choose(`${title ?? host}: ${listing.path}`, options);
    if (choice === null) return null;
    if (choice === 0) return listing.path;
    if (choice === 1) {
      const typed = await dialogs.prompt(t('act.folderPathOn', { host }), listing.path, { action: t('act.choose') });
      if (typed === null) return null;
      if (typed.trim()) return typed.trim();
      continue;
    }
    const target =
      choice === 2 && listing.parent ? listing.parent : listing.dirs[choice - (listing.parent ? 3 : 2)].path;
    listing = await call('remote:browse', target);
  }
}

function ensureInteractiveProject(code: string) {
  return resolveCodeProject(code, (title) =>
    getApp().remote ? pickRemoteFolder(title) : call('app:pickFolder', title),
  ).catch(fail);
}

/** The host owns git operations; folder selection stays on the machine the project will live on. */
export async function startFromPr() {
  const previous = getApp().prImport;
  if (previous && 'id' in previous) return;
  const id = crypto.randomUUID();
  const setStage = (stage: PrImportStage) => setApp((st) => void (st.prImport = { id, stage }));
  let url = previous?.url ?? '';
  setStage('input');
  try {
    const input = await dialogs.prompt(t('prstart.label'), url, {
      placeholder: 'https://github.com/owner/repo/pull/123',
      action: t('prstart.start'),
    });
    if (!input?.trim()) return;
    url = input.trim();
    const st = getApp();
    const { projects, prefs, remote } = st;
    const paths = projects.map((p) => p.path);
    const options = { ...newSessionModelOptions(st), mode: prefs.mode, outputStyle: prefs.outputStyle };
    setStage('reading');
    let result = await call('sessions:fromPr', url, paths, null, options, id);
    if (result.kind === 'folder') {
      setStage('folder');
      if (!(await dialogs.confirm(t('prstart.clone'), t('prstart.cloneBody', { repo: result.repo }), t('act.choose'))))
        return;
      const parent = remote ? await pickRemoteFolder() : await call('app:pickFolder');
      if (!parent) return;
      setStage('reading');
      result = await call('sessions:fromPr', url, paths, parent, options, id);
    }
    if (result.kind !== 'session') return;
    setStage('opening');
    const { meta } = result;
    const key = projectPathKey(meta.projectPath);
    if (!getApp().projects.some((p) => projectPathKey(p.path) === key))
      await call('projects:addPath', meta.projectPath);
    setApp((st) => {
      st.sessions[meta.id] ??= emptySession(meta);
    });
    await openSession(meta.id);
  } catch (err) {
    setApp((st) => void (st.prImport = { error: errText(err), url }));
  } finally {
    setApp((st) => {
      if (st.prImport && 'id' in st.prImport && st.prImport.id === id) st.prImport = null;
    });
  }
}

export async function addProject() {
  if (getApp().remote) {
    try {
      const dir = await pickRemoteFolder();
      if (!dir) return;
      const project = await call('projects:addPath', dir);
      setApp((st) => void (st.projects = [project, ...st.projects.filter((p) => p.path !== project.path)]));
      await ensureInteractiveProject(project.path);
      selectProject(project.path);
    } catch (err) {
      fail(err);
    }
    return;
  }
  try {
    const added = await call('projects:add');
    if (!added) return;
    let project = added.kind === 'added' ? added.project : null;
    let adopt = null;
    if (added.kind === 'worktree') {
      const { info } = added;
      const main = fname(info.mainRoot);
      const choice = await dialogs.choose(t('act.isWorktree', { name: fname(info.path), main }), [
        {
          label: t('act.asSession', { main }),
          hint:
            t('act.asSessionHint', { branch: info.branch ?? t('act.detached') }) +
            (added.known ? '' : t('act.asSessionAdd', { main })),
        },
        { label: t('act.asProject'), hint: t('act.asProjectHint') },
      ]);
      if (choice === null) return;
      const result = await call('projects:adoptWorktree', choice === 0 ? 'session' : 'project');
      if (!result) return;
      project = result.project;
      adopt = result.adopt;
    }
    if (!project) return;
    await ensureInteractiveProject(project.path);
    const projects = await call('projects:list');
    setApp((st) => void (st.projects = projects));
    selectProject(project.path);
    setApp((st) => void (st.adopt = adopt));
  } catch (err) {
    fail(err);
  }
}

/** Take a project out of Pi-studio's list. The folder stays; its sessions are archived, not deleted. */
export async function removeProject(path: string) {
  const key = projectPathKey(path);
  const sessions = Object.values(getApp().sessions).filter(
    (s) => s.meta.kind === 'code' && projectPathKey(s.meta.projectPath) === key && !s.meta.archived,
  );
  const note = sessions.length ? t('act.removeProjectNote', { n: sessions.length }) : '';
  if (
    !(await dialogs.confirm(
      t('act.removeProjectTitle', { name: fname(path) }),
      `${t('act.removeProjectBody')}${note}`,
      t('act.remove'),
      true,
    ))
  )
    return;
  try {
    for (const s of sessions) {
      await call('sessions:archive', s.meta.id);
      updateSession(s.meta.id, (v) => {
        v.meta.archived = true;
        v.loaded = false;
        v.running = false;
      });
    }
    const projects = await call('projects:remove', path);
    const cur = currentSession();
    if (cur?.meta.kind === 'code' && projectPathKey(cur.meta.projectPath) === key) showWelcome();
    setApp((st) => {
      st.projects = projects;
      if (st.prefs.project && projectPathKey(st.prefs.project) === key) st.prefs.project = null;
      if (st.adopt && projectPathKey(st.adopt.mainRoot) === key) st.adopt = null;
    });
    if (!getApp().prefs.project) setPref('project', projects[0]?.path ?? null);
  } catch (err) {
    fail(err);
  }
}

// ------------------------------------------------------------ suggested tasks

const keyOf = (item: { toolCallId: string }, index: number) => `${item.toolCallId}:${index}`;

function handoffDefaults(from: SessionMeta) {
  return workspaceDefaults(
    from.kind === 'code'
      ? [from.projectPath]
      : (getApp().workFolders.find((p) => p.path === from.projectPath)?.codeFolders ?? []),
  );
}

/** Only follow a launch from the visible conversation. Start all consequently previews just its first child. */
function previewTask(parentId: string, key: string, kind: SessionKind, prompt: string) {
  const s = getApp();
  if (
    s.current !== parentId ||
    s.customize ||
    s.scheduled ||
    s.archived ||
    s.activity ||
    s.artifacts ||
    s.workProjects ||
    s.pluginPage
  )
    return;
  setApp((st) => {
    st.current = null;
    st.view = viewOf(kind);
    st.creating = { kind: 'task', key, parentId, prompt };
    st.menu = null;
  });
}

function taskCreated(key: string, meta: SessionMeta) {
  setApp((st) => void (st.sessions[meta.id] ??= emptySession(meta)));
  if (getApp().creating?.key === key) void openSession(meta.id);
}

function restoreTaskSource(key?: string) {
  const preview = getApp().creating;
  if (preview?.kind !== 'task' || (key && preview.key !== key)) return false;
  if (getApp().sessions[preview.parentId] && !getApp().sessions[preview.parentId].meta.archived)
    void openSession(preview.parentId);
  else showWelcome();
  return true;
}

const startingSuggestions = new Set<string>();
export async function startSuggested(sid: string, item: { toolCallId: string }, index: number, task: SpawnTask) {
  const from = getApp().sessions[sid]?.meta;
  const key = keyOf(item, index);
  const launchId = `${sid}:${key}`;
  if (!from || from.suggestions?.[key] || startingSuggestions.has(launchId)) return;
  startingSuggestions.add(launchId);
  previewTask(sid, launchId, task.codeFolder ? 'code' : from.kind, task.prompt);
  try {
    const meta = await call('sessions:spawn', sid, task, key, workspaceDefaults([task.codeFolder ?? from.projectPath]));
    taskCreated(launchId, meta);
  } catch (err) {
    restoreTaskSource(launchId);
    fail(err);
  } finally {
    startingSuggestions.delete(launchId);
  }
}

/** Hand a suggested task to the session that suggested it. */
export async function doSuggestedHere(sid: string, item: { toolCallId: string }, index: number, task: SpawnTask) {
  try {
    const meta = await call('sessions:update', sid, { suggestion: { key: keyOf(item, index), state: 'here' } });
    updateSession(sid, (v) => void (v.meta = meta));
    const busy = !!getApp().sessions[sid]?.running;
    await call(
      'sessions:prompt',
      sid,
      { text: encodeTaskMessage(task.title, task.prompt), attachments: [], clientId: crypto.randomUUID() },
      busy ? 'followUp' : 'steer',
    );
  } catch (err) {
    fail(err);
  }
}

export async function dismissSuggested(sid: string, item: { toolCallId: string }, index: number) {
  try {
    const meta = await call('sessions:update', sid, { suggestion: { key: keyOf(item, index), state: 'dismissed' } });
    updateSession(sid, (v) => void (v.meta = meta));
  } catch (err) {
    fail(err);
  }
}

export async function importCliSession() {
  const { view, prefs } = getApp();
  if (view !== 'code' || !prefs.project) return;
  const list = await call('sessions:importable', prefs.project).catch(() => []);
  if (!list.length) return;
  const index =
    list.length === 1
      ? 0
      : await dialogs.choose(
          t('act.importTitle'),
          list.map((s) => ({
            label: s.name || s.firstPrompt?.slice(0, 60) || s.id,
            hint: new Date(s.mtime).toLocaleString(),
          })),
        );
  if (index == null) return;
  try {
    const meta: SessionMeta = await call('sessions:import', list[index].file);
    setApp((st) => void (st.sessions[meta.id] = emptySession(meta)));
    await openSession(meta.id);
  } catch (err) {
    fail(err);
  }
}

/** Save what the Projects page edits; the list the host answers with replaces the one in the store. */
export async function updateWorkProject(path: string, patch: WorkProjectPatch) {
  try {
    const folders = await call('work:update', path, patch);
    setApp((st) => void (st.workFolders = folders));
    return true;
  } catch (err) {
    fail(err);
    return false;
  }
}

/** Open a new Work task in a project: the folder is chosen and the welcome page shown. */
export function newProjectTask(path: string) {
  setView('work');
  setWorkFolder(path);
  showTaskWelcome();
}

export function setWorkFolder(folder: string | null) {
  setPref('workFolder', folder);
  if (folder) call('work:useFolder', folder).catch(() => {});
  if (!getApp().current) activateDraftFor();
}

export async function addWorkFolder() {
  try {
    let folder;
    if (getApp().remote) {
      const dir = await pickRemoteFolder();
      folder = dir ? await call('work:addPath', dir) : null;
    } else {
      folder = await call('work:addFolder');
    }
    if (!folder) return;
    const folders = await call('work:folders');
    setApp((st) => void (st.workFolders = folders));
    setWorkFolder(folder.path);
  } catch (err) {
    fail(err);
  }
}

/** Narrow windows: once the user has picked something in the sidebar, give the space back. */
export function collapseSidebarIfCompact() {
  if (window.innerWidth < COMPACT_WINDOW_WIDTH && !getApp().sidebarCollapsed) toggleSidebar(true);
}

export function toggleSidebar(collapsed?: boolean) {
  const next = collapsed ?? !getApp().sidebarCollapsed;
  setApp((st) => void (st.sidebarCollapsed = next));
  try {
    localStorage.setItem('cc_collapsed', JSON.stringify(next));
  } catch {
    // Storage can be unavailable; the main process stores the real setting.
  }
  call('settings:set', { sidebarCollapsed: next }).catch(() => {});
}

export { getDraft };
