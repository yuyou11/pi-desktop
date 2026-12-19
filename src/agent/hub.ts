// Session hub: every desktop session is an in-process pi AgentSession (through an
// AgentSessionRuntime, so /clear and forks can replace it), plus the session
// metadata, worktrees, CLI-session import and naming around it.
import { tr } from '@shared/i18n/runtime';
import { userProfilePrompt } from '@shared/user-profile';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  estimateTokens,
  formatSkillsForPrompt,
  getAgentDir,
  getLatestCompactionEntry,
  hasTrustRequiringProjectResources,
  ModelRuntime,
  ProjectTrustStore,
  sessionEntryToContextMessages,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
  type ExtensionUIContext,
} from '@earendil-works/pi-coding-agent';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { buildMessage, decodeUserContent } from '@shared/attachments';
import { todoMessage } from '@shared/todo-message';
import { desktopCodemode } from './desktop-codemode';
import { discoverModels } from './endpoints';
import { opencodeGoProvider } from './opencode-go-catalog';
import type {
  AgentDraft,
  AgentMessage,
  ApiArgs,
  BashRunOptions,
  BashRunResult,
  ConnectorDraft,
  ConnectorTool,
  PluginResource,
  PromptDraft,
  SkillDraft,
  ChangeSet,
  ContextBreakdown,
  CreateSessionOptions,
  FromPrOptions,
  FromPrResult,
  FromPrStage,
  PrBinding,
  DiffBase,
  DiffComparison,
  HostEvent,
  HostResource,
  ImportableSession,
  ModelInfo,
  OpenSessionResult,
  NestedFileOutput,
  FileContent,
  OutputStyle,
  PermissionMode,
  PrStatus,
  SessionCleanup,
  SessionMeta,
  SessionRemoval,
  SessionState,
  SessionStats,
  SnapshotChange,
  SetupStep,
  Settings,
  SideChat,
  SpawnTask,
  WorkspaceDefaults,
  SubagentProgress,
  WorkIdea,
  WorkIdeasModelMode,
  SessionSummary,
  SlashCommand,
  StreamingBehavior,
  SuggestionOptions,
  ThinkingLevel,
  ToolOption,
  UiRequest,
  UiRequestInput,
  UiResponse,
} from '@shared/protocol';
import {
  AUTO_REVIEW_DEFAULT_TIMEOUT,
  AUTO_REVIEW_MAX_TIMEOUT,
  AUTO_REVIEW_MIN_TIMEOUT,
  MAX_SESSION_DESCRIPTION,
  MAX_SESSION_TITLE,
  SHELL_SESSION_MODES,
} from '@shared/protocol';
import { decodeCommandMessage, encodeUserCommandMessage, isCommandMessage } from '@shared/command-message';
import { bindRemotes, clonePrProject, fetchPrTips, findPrProject, parsePrUrl, resolvePr, trackPrHead } from './from-pr';
import { expandUserCommand } from './prompt-template';
import { sessionWorkspace } from '@shared/session-workspace';
import {
  decodePeerMessage,
  encodePeerMessage,
  isPeerMessage,
  peerMessageBody,
  queuedPeerMessages,
} from '@shared/peer-message';
import { decodePrEvent, encodePrEvent, isPrEvent } from '@shared/pr-event';
import { diffStats } from '@shared/tool-previews';
import { decodeTaskMessage, encodeTaskMessage, isTaskMessage } from '@shared/task-message';
import { BUILTIN_PET_IDS } from '@shared/pets';
import type { DeepSeekExportSummary, DeepSeekImportRequest } from '@shared/deepseek';
import type { CherryExportSummary, CherryImportRequest } from '@shared/cherry';
import { DEFAULT_SETTINGS, normalizeSettings } from '@shared/settings';
import { HANDOFF_CUSTOM_TYPE, MINUTE_MS, IDLE_RESET_MIN_TOKENS, idleResetMinutes, modelKey } from '@shared/idle-reset';
import { buildHandoff, declaredCacheMinutes } from './handoff';
import {
  appAgentsDir,
  appChatsDir,
  appPetsDir,
  appPluginDataDir,
  appPluginsFile,
  appSkillsDir,
  appWorkDir,
  appExtensionsDir,
  worktreeDir as resolveWorktreeDir,
} from './app-paths';
import { writeBuiltinSkills } from './builtin-skills';
import { scaffoldPlugin } from './plugin-scaffold';
import { validatePromptPayload } from './attachments';
import { importDeepSeekChats, scanDeepSeekExport } from './deepseek';
import { importCherryChats, scanCherryExport } from './cherry';
import { KnowledgeManager } from './knowledge/manager';
import { createKnowledgeExtension } from './knowledge/tools';
import { KB_DIR_NAME } from './knowledge/constants';
import { SpeechModelManager } from './speech/model';
import { MinutesManager } from './minutes/manager';
import toolsPrompt from './tools-prompt.md?raw';
import workPrompt from './work-prompt.md?raw';
import chatPrompt from './chat-prompt.md?raw';
import mathPrompt from './math-prompt.md?raw';
import { registerDemoModel } from './demo-model';
import { applyChildPath } from './env';
import * as customize from './customize';
import { DesktopPlugins } from './plugins';
import { PluginHosts } from './plugin-host';
import { agentCatalog, agentPrompt, loadAgents, removeAgent, saveAgent } from './agents';
import type { CustomizeHost, ScheduleHost, SettingsHost } from './manage-tools';
import { listPets, removePet, savePet } from './pets';
import { ArtifactService } from './artifacts';
import { ObjectStorage } from './storage';
import { WebSearch } from './web-search';
import { REQUEST_ORIGIN, type RequestOrigin } from '@shared/request-log';
import { supportsFast } from './request-hook/fast';
import { recordRequests } from './request-hook/hook';
import { RequestLog } from './request-hook/log';
import { withOrigin } from './request-hook/origin';
import {
  CHAT_TOOL_NAMES,
  createDesktopKit,
  isRiskyCommand,
  SHELL_TOOL_NAMES,
  type KitHost,
  type KitState,
  type SessionScope,
  type SubagentRun,
} from './desktop-kit';
import { sessionGoal } from './session-goal';
import type { ShellCommands } from './shell-session';
import { CODEMODE_TOOL, hasScriptToolRow } from '@shared/script-tools';
import { SCRIPT_TOOL_ENTRY, scriptToolResult, withScriptTools } from './script-tool-history';
import { toWireEvent } from './events';
import {
  locateSessionFile,
  readSessionFile,
  readSessionImage,
  readSessionMedia,
  readWorkspaceFile,
  resolveSessionPath,
  searchSessionFiles,
} from './files';
import * as git from './git';
import { ModelAdmin } from './model-admin';
import { IDLE_FIRST_MS, PrWatcher, type PrPending } from './pr-watch';
import { allowsPrRepair, normalizePrBar, type PrBarSettings } from '@shared/pr-bar-settings';
import * as naming from './naming';
import { formatPeerHints } from './session-peers';
import type { Scheduler } from './scheduler';
import { pickSideModel } from './side-model';
import { ActivityRecorder } from './activity';
import { Store } from './store';
import { ProjectBook } from './remote/workspace';
import { PersonaBook } from './personas';
import { readUserProfile, writeUserProfile } from './user-profile';
import { editProject, projectContext, remember } from './work-project';
import type { WorkScope } from './work-scope';
import * as prediction from './suggest';
import * as sideChat from './side-chat';
import * as workIdeas from './work-ideas';
import * as autoReview from './auto-review';

const NAMES = [
  'trusting-maxwell',
  'eager-lovelace',
  'quiet-hopper',
  'brave-turing',
  'calm-knuth',
  'swift-ritchie',
  'bold-curie',
  'keen-dijkstra',
];
/** Tools on top of pi's defaults (read, bash, edit, write). */
const EXTRA_TOOLS = ['+grep', '+find', '+ls'];
/** Tools whose successful paths become files the current session can open from Work's output list. */
const OUTPUT_TOOLS = new Set(['write', 'edit']);
const PRESENT_FILES_TOOL = 'pidesk_present_files';
const UNDO_ENTRY_TYPE = 'pi-desktop-undo';
/** Successful nested output outside the session: remember its exact path, never an undo snapshot. */
const NESTED_OUTPUT_ENTRY_TYPE = 'pi-desktop-nested-output';
/** Avoid putting unbounded file snapshots into a session's undo history. */
const UNDO_SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;

type FileSnapshot = { exists: boolean; data: string | null; recoverable: boolean };
type UndoRecord = { toolCallId: string; path: string; before: FileSnapshot; after: FileSnapshot };

function snapshotFile(file: string): FileSnapshot {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { exists: false, data: null, recoverable: true };
    if (stat.size > UNDO_SNAPSHOT_MAX_BYTES) return { exists: true, data: null, recoverable: false };
    return { exists: true, data: fs.readFileSync(file).toString('base64'), recoverable: true };
  } catch (err: any) {
    return err?.code === 'ENOENT'
      ? { exists: false, data: null, recoverable: true }
      : { exists: true, data: null, recoverable: false };
  }
}

function snapshotContent({ before, after }: UndoRecord): FileContent {
  const old = before.data === null ? null : Buffer.from(before.data, 'base64');
  const next = after.data === null ? null : Buffer.from(after.data, 'base64');
  const binary = !before.recoverable || !after.recoverable || !!old?.includes(0) || !!next?.includes(0);
  return {
    before: binary ? null : (old?.toString('utf8') ?? null),
    after: binary ? null : (next?.toString('utf8') ?? null),
    binary,
  };
}

function fileOutput(record: UndoRecord, meta: SessionMeta): NestedFileOutput {
  return {
    toolCallId: record.toolCallId,
    path: record.path,
    kind: record.before.exists ? 'edit' : 'write',
    ...(!meta.baseCommit && { content: snapshotContent(record) }),
  };
}

function sameSnapshot(actual: FileSnapshot, expected: FileSnapshot) {
  return (
    actual.recoverable && expected.recoverable && actual.exists === expected.exists && actual.data === expected.data
  );
}

function restoreSnapshot(file: string, snapshot: FileSnapshot) {
  if (!snapshot.recoverable) throw new Error(`The file is too large to undo safely: ${file}`);
  if (!snapshot.exists) {
    try {
      fs.unlinkSync(file);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }
    return;
  }
  if (snapshot.data === null) throw new Error(`The previous contents could not be saved: ${file}`);
  fs.writeFileSync(file, Buffer.from(snapshot.data, 'base64'));
}

/** Store key: the user said no to importing Claude Code's skills. */
const CLAUDE_SKILLS_DECLINED = 'claudeSkillsDeclined';
/** The session tools: how many sessions a listing names, how many messages a read returns at most. */
const PEER_LIST_MAX = 30;
const PEER_READ_MAX = 30;
/** A listing's query reads the messages of only this many recent sessions, this many messages each. */
const PEER_SEARCH_FILES = 100;
const PEER_SEARCH_MESSAGES = 200;

interface PendingUi {
  request: UiRequest;
  done: (response: UiResponse, label: string) => void;
}

/** One open session. `runtime.session` changes on /clear and forks; everything else stays. */
interface Live {
  id: string;
  runtime: AgentSessionRuntime;
  kit: KitState;
  /** New Session choices from the window asking for the handoff, not the parent's own checkout. */
  workspaceDefaults?: WorkspaceDefaults;
  pending: Map<string, PendingUi>;
  unsubscribe?: () => void;
  status: 'idle' | 'running';
  metadataTurn?: {
    task: string;
    startedAt: number;
    progress?: string;
    checkpoint?: string;
    /** First user message of the session; only the turn that first sees it may name the title once. */
    titleSource?: string;
  };
  metadataRun?: AbortController;
  /** Bumped on dispose: prompts still preparing must not reach a new session. */
  generation: number;
  /** Exclusive session updates: history navigation or resource reload. */
  historyBusy: boolean;
  /** Disposal waits for a reload before shutting down the resulting extension runtime. */
  reloadTask?: Promise<void>;
  disposed: boolean;
  /** Running `task` subagents by tool call id, so one can be stopped on its own. */
  tasks: Map<string, AbortController>;
  /** The current turn came from an enabled PR watcher, not from the composer. */
  prAutomation: boolean;
  prTurnAllowed?: () => boolean;
  /** Model-approved commands, scoped to the task that was active when they were reviewed. */
  reviewedCalls: Set<string>;
  /** The shell behind the session's `bash` tool; the composer's `!command` runs in the same one. */
  shell?: ShellCommands;
  /** Exact files this session successfully wrote, edited, or presented to the user. */
  outputPaths: Set<string>;
  /** Write/edit paths waiting for their tool result, so failed calls are not authorized. */
  pendingOutputPaths: Map<string, string>;
  /** File snapshots captured before a write/edit tool finishes. */
  pendingUndo: Map<string, { path: string; before: FileSnapshot }>;
  scriptParents: Set<string>;
  pendingScriptTools: Map<string, { parentToolCallId: string; args: Record<string, unknown> }>;
}

/** Rough token count for text the SDK does not measure for us. */
/** The review timeout setting in seconds, kept in range whatever the stored value is. */
const clampTimeout = (seconds: unknown) =>
  Math.min(
    AUTO_REVIEW_MAX_TIMEOUT,
    Math.max(AUTO_REVIEW_MIN_TIMEOUT, Math.round(Number(seconds)) || AUTO_REVIEW_DEFAULT_TIMEOUT),
  );
const approxTokens = (text: string) => Math.ceil(text.length / 4);

/** What a subagent tool call shows in its transcript, and what it is doing meanwhile. */
function subagentStepLabel(name: string, args: any) {
  const a = args ?? {};
  switch (name) {
    case 'bash':
      return { label: String(a.command ?? ''), activity: 'Running a command' };
    case 'read':
      return { label: String(a.path ?? ''), activity: `Reading ${path.basename(String(a.path ?? 'a file'))}` };
    case 'grep':
      return { label: String(a.pattern ?? ''), activity: 'Searching' };
    case 'find':
      return { label: String(a.pattern ?? a.path ?? ''), activity: 'Finding files' };
    case 'ls':
      return { label: String(a.path ?? '.'), activity: 'Listing files' };
    default:
      return { label: name, activity: `Using ${name}` };
  }
}

/** API families whose official catalog can be read for display names. */
const OFFICIAL_NAME_PROTOCOLS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
  'mistral-conversations',
] as const;
const OFFICIAL_NAME_TIMEOUT_MS = 8_000;

export interface HubOptions {
  browser?(
    sid: string,
    command: import('@shared/browser-task').BrowserTaskCommand,
    signal?: AbortSignal,
  ): Promise<unknown>;
  /** Pi Desktop's own data folder (`~/.pi-desktop` unless `PI_DESKTOP_HOME` is set). */
  dataDir: string;
  emit: (event: HostEvent) => void;
  /** pi's config directory (auth.json, models.json, settings, extensions). Default ~/.pi/agent. */
  agentDir?: string;
  /** Where CLI sessions are discovered for import. Default <agentDir>/sessions. */
  cliSessionsDir?: string;
  /** Register the offline demo model (dev and tests only; packaged builds leave it off). */
  demoModel?: boolean;
}

interface PrWatchEntry {
  watcher: PrWatcher;
  /** The PR this entry is watching: a different number means a different comment history. */
  num?: number;
  timer?: ReturnType<typeof setTimeout>;
  /** The `gh` call in flight: disposing has to wait for it, or Windows keeps the worktree locked. */
  read?: Promise<unknown>;
  /** A look is running; another request waits for it instead of reading the same snapshot twice. */
  busy?: boolean;
  again?: boolean;
}

/** Messages the latest compaction summarized away: still in the session entries, no longer in the model's context. */
export function compactedMessages(manager: SessionManager): AgentMessage[] {
  const branch = manager.getBranch();
  const latest = getLatestCompactionEntry(branch);
  if (!latest) return [];
  const at = branch.findIndex((entry) => entry.id === latest.id);
  const kept = branch.findIndex((entry) => entry.id === latest.firstKeptEntryId);
  // Everything before the kept tail, and never the summary itself: it is the card the transcript shows.
  const end = kept >= 0 && (at < 0 || kept < at) ? kept : at;
  if (end < 0) return [];
  // SAFETY: the protocol reads a subset of SDK messages; their content blocks are structured-cloneable.
  return branch.slice(0, end).flatMap((entry) => sessionEntryToContextMessages(entry)) as unknown as AgentMessage[];
}

/**
 * Drops everything above the newest handoff card from the model's context — the whole effect of a
 * rebuild. Append-only: the messages stay in the session file and behind the card.
 */
export function dropContextAbove(manager: SessionManager): void {
  // The projection is what the model would see: it already excludes what an earlier rebuild dropped.
  const { entries } = manager.buildSessionProjection();
  const isCard = (entry: { type: string; customType?: string }) =>
    entry.type === 'custom_message' && entry.customType === HANDOFF_CUSTOM_TYPE;
  const newest = entries.filter((item) => isCard(item.sourceEntry)).at(-1)?.sourceEntry.id;
  for (const { sourceEntry } of entries) {
    if (sourceEntry.type === 'message') manager.appendContextEdit(sourceEntry.id, null);
    // An earlier card is dropped too, so only the newest one sits in the context.
    else if (isCard(sourceEntry) && sourceEntry.id !== newest) manager.appendContextEdit(sourceEntry.id, null);
  }
}

/**
 * Messages an idle rebuild took out of the model's context: the ones the newest handoff card stands
 * in for. They stay in the session file, so the transcript can show them again on demand.
 */
export function omittedMessages(manager: SessionManager): AgentMessage[] {
  const branch = manager.getBranch();
  const cards = branch.filter((entry) => entry.type === 'custom_message' && entry.customType === HANDOFF_CUSTOM_TYPE);
  const newest = cards.at(-1);
  if (!newest) return [];
  const omitted = new Set<string>();
  for (const entry of branch)
    if (entry.type === 'context_edit' && entry.replacement === null) omitted.add(entry.targetId);
  if (!omitted.size) return [];
  // Only after the previous rebuild's card: what that one replaced belongs behind it, not behind this one.
  const previous = cards.at(-2);
  const from = previous ? branch.indexOf(previous) : 0;
  // SAFETY: the protocol reads a subset of SDK messages; their content blocks are structured-cloneable.
  return branch
    .slice(from, branch.indexOf(newest))
    .filter((entry) => omitted.has(entry.id))
    .flatMap((entry) => sessionEntryToContextMessages(entry)) as unknown as AgentMessage[];
}

export class SessionHub {
  readonly agentDir: string;
  models!: ModelRuntime;
  /** Accounts, API keys and custom endpoints; shares auth.json and models.json with pi. */
  admin!: ModelAdmin;
  /** Set by the host once it exists; it needs the hub, so the hub can't build it. */
  scheduler: Scheduler | null = null;
  private readonly store: Store;
  /** The Work projects, kept in the same store the app's Projects page edits. */
  readonly projects: ProjectBook;
  /** Persona cards a session can adopt; covers sit beside the sessions. */
  readonly personas: PersonaBook;
  /** What the user did each day; fed by the handlers, so tasks, peers and PR watches never count. */
  readonly activity: ActivityRecorder;
  /** Local files and folders the model may search; the registry and its indexing jobs. */
  readonly knowledge: KnowledgeManager;
  /** The local speech recognition model, downloaded on first use. */
  readonly speech: SpeechModelManager;
  /** Meeting-minutes recordings and their streaming speech worker. */
  readonly minutes: MinutesManager;
  /** The user's S3-compatible bucket, for everything the app keeps off this machine. */
  readonly storage: ObjectStorage;
  /** The model's web pages, which can be published to that bucket. */
  readonly artifacts: ArtifactService;
  /** The model's web search and page fetching, with the user's engine keys. */
  readonly web: WebSearch;
  /** Every model request the app sent, with its tokens and cost; the hook that fills it is set up in init. */
  readonly requests: RequestLog;
  private settings!: SettingsManager;
  private metas: SessionMeta[];
  private readonly live = new Map<string, Live>();
  private readonly opening = new Map<string, Promise<Live>>();
  private readonly trust: ProjectTrustStore;
  private namers = new Set<AbortController>();
  /** In-flight next-message predictions, so a new turn or a closed session can cancel them. */
  private suggesters = new Map<string, AbortController>();
  /** Side chats (/btw) by session, and their in-flight requests. */
  private sideChats = new Map<string, Map<string, SideChat>>();
  private sideRuns = new Map<SideChat, AbortController>();
  /** Model catalog refreshes are serialized: a refresh reloads models.json, so two in flight can drop a provider. */
  private modelRefresh: Promise<unknown> = Promise.resolve();
  /** Display names synced from each provider's own model list, keyed by `provider\0model`. */
  private readonly officialModelNames = new Map<string, string>();
  /**
   * One PR watcher per live Code session. GitHub is the event source: the bar reads its status,
   * and the session's switches decide which of its changes are worth a turn of their own.
   */
  private readonly prWatches = new Map<string, PrWatchEntry>();
  /** Where each session's open PR merges into, when that is known. */
  private readonly prBases = new Map<string, string>();
  /** The slow look at open PRs of sessions that are not open, and the `gh` call it has in flight. */
  private idlePrTimer?: ReturnType<typeof setTimeout>;
  private idlePrRead?: { id: string; read: Promise<unknown> };
  private idlePrBusy = false;
  private prWatchEpoch = 0;
  private prBar: PrBarSettings;
  private shuttingDown = false;

  constructor(private readonly opts: HubOptions) {
    this.agentDir = opts.agentDir ?? getAgentDir();
    this.store = new Store(opts.dataDir);
    this.prBar = normalizePrBar(this.storedSettings().prBar);
    this.projects = new ProjectBook(this.store, (resource) => this.resourceChanged(resource));
    this.personas = new PersonaBook(this.store, opts.dataDir);
    this.activity = new ActivityRecorder(this.store);
    this.knowledge = new KnowledgeManager(opts.dataDir, {
      progress: (update) => {
        this.emit({ type: 'knowledge', update });
        if ((update.phase === 'downloading' || update.phase === 'assembling') && update.file) {
          this.emit({
            type: 'localModel',
            update: {
              id: 'embedding',
              file: update.file,
              done: update.done,
              total: update.total,
              bytesPerSecond: update.bytesPerSecond ?? 0,
              connections: update.connections ?? 0,
              phase: update.phase,
            },
          });
        }
      },
      changed: () => {
        this.resourceChanged('knowledge');
        this.resourceChanged('localModels');
      },
    });
    this.speech = new SpeechModelManager(opts.dataDir, {
      progress: (update) => this.emit({ type: 'localModel', update }),
      changed: () => this.resourceChanged('localModels'),
    });
    this.minutes = new MinutesManager(opts.dataDir, {
      update: (recording) => this.emit({ type: 'minutes', recording }),
      changed: () => this.resourceChanged('minutes'),
    });
    this.storage = new ObjectStorage(opts.dataDir);
    this.artifacts = new ArtifactService(opts.dataDir, this.storage);
    this.web = new WebSearch(opts.dataDir);
    this.requests = new RequestLog(opts.dataDir);
    // A main session's requests carry the id pi gave it, which the hub's own session ids don't match.
    this.requests.resolveSession = (sessionId) => {
      for (const live of this.live.values()) {
        if (live.runtime?.session?.sessionId === sessionId)
          return { origin: this.meta(live.id).kind, session: live.id };
      }
      return undefined;
    };
    this.requests.findSession = (storedId) => {
      const m = this.metas.find((x) => x.id !== storedId && x.sessionFile?.includes(storedId));
      return m ? { origin: m.kind, session: m.id } : undefined;
    };
    this.metas = this.store.get<SessionMeta[]>('sessions', []);
    this.trust = new ProjectTrustStore(this.agentDir);
  }

  async init() {
    // Every tool spawns children with process.env, and pi resolves bash through PATH.
    applyChildPath();
    // Pi Desktop's own extension folder (distinct from pi's <agentDir>/extensions).
    fs.mkdirSync(appExtensionsDir(this.opts.dataDir), { recursive: true });
    fs.mkdirSync(appAgentsDir(this.opts.dataDir), { recursive: true });
    // A registry written by the in-place version is copied into the managed
    // raw/ layout before any view can see it.
    await this.knowledge.init();
    // Skills that ship with the app, refreshed here so an update reaches every project.
    writeBuiltinSkills(appSkillsDir(this.opts.dataDir));
    this.models = await ModelRuntime.create({
      authPath: path.join(this.agentDir, 'auth.json'),
      modelsPath: path.join(this.agentDir, 'models.json'),
      signal: AbortSignal.timeout(15_000),
    });
    // OpenCode Go's gateway publishes newer model revisions than pi's bundled catalog.
    this.models.registerNativeProvider(opencodeGoProvider());
    if (this.opts.demoModel) registerDemoModel(this.models);
    this.settings = SettingsManager.create(os.homedir(), this.agentDir);
    this.admin = new ModelAdmin({
      agentDir: this.agentDir,
      dataDir: this.opts.dataDir,
      models: () => this.models,
      refresh: (options) => this.refreshModels(options),
      deviceId: () => this.settings.getOrCreateDeviceId(),
      emit: (event) => this.emit(event),
      officialName: (provider, model) => this.officialModelNames.get(`${provider}\0${model}`),
    });
    recordRequests(this.models, this.requests, undefined, {
      modelForSession: (id) => this.metas.find((m) => m.id === id)?.fastModel,
      capability: (key) => this.admin.fastCapability(key),
    });
    // Refresh every provider's catalog in the background on each launch. The new lists
    // replace the cached ones silently; failures keep the cache and are never reported.
    void this.refreshModels({ force: true, signal: AbortSignal.timeout(15_000) })
      .then((result) => {
        if (!result.aborted && !this.shuttingDown) this.resourceChanged('models');
      })
      .catch(() => {});
    this.scheduleIdlePrs(IDLE_FIRST_MS);
  }

  /** Queue a catalog refresh behind any other refresh (each one reloads models.json). */
  refreshModels(options: { allowNetwork?: boolean; providers?: string[]; force?: boolean; signal?: AbortSignal } = {}) {
    const run = async () => {
      this.admin.refreshFastCapabilities();
      const result = await this.models.refresh(options);
      const networkAllowed = options.allowNetwork ?? process.env.PI_OFFLINE === undefined;
      if (networkAllowed) await this.syncOfficialModelNames(options.providers);
      return result;
    };
    const next = this.modelRefresh.then(run, run);
    this.modelRefresh = next.catch(() => {});
    return next;
  }

  /**
   * Key-activated providers publish their own `/models` names; sync those display names
   * over pi's catalog. Requests stay best effort: failures keep the current names.
   */
  private async syncOfficialModelNames(only?: readonly string[]) {
    const selected = only ? new Set(only) : null;
    await Promise.all(
      this.models.getProviders().map(async (provider) => {
        const id = provider.id;
        if (id === 'demo' || id === 'opencode-go' || (selected && !selected.has(id))) return;
        if (this.models.isUsingOAuth(id)) return;
        const models = this.models.getModels(id);
        const protocols = OFFICIAL_NAME_PROTOCOLS.filter((api) => models.some((model) => model.api === api));
        if (!protocols.length) return;
        const auth = await this.models
          .getAuth(id, { signal: AbortSignal.timeout(OFFICIAL_NAME_TIMEOUT_MS) })
          .catch(() => undefined);
        const apiKey = auth?.auth.apiKey;
        if (!apiKey) return;
        const headers = auth?.auth.headers
          ? Object.fromEntries(
              Object.entries(auth.auth.headers).filter(
                (entry): entry is [string, string] => typeof entry[1] === 'string',
              ),
            )
          : undefined;
        for (const api of protocols) {
          const baseUrl = (provider.baseUrl ?? models.find((model) => model.api === api)?.baseUrl ?? '').trim();
          if (!baseUrl || baseUrl.includes('{')) continue;
          const found = await discoverModels({
            baseUrl,
            api,
            apiKey,
            headers,
            signal: AbortSignal.timeout(OFFICIAL_NAME_TIMEOUT_MS),
          });
          let synced = 0;
          for (const model of found.models) {
            if (!model.name) continue;
            this.officialModelNames.set(`${id}\0${model.id}`, model.name);
            synced++;
          }
          if (synced > 0) break;
        }
      }),
    ).catch(() => {});
  }

  private emit(event: HostEvent) {
    this.opts.emit(event);
  }
  /** Host-owned data changed under the windows: the views showing that resource read it again. */
  resourceChanged(resource: HostResource) {
    this.emit({ type: 'changed', resource });
  }
  /** A change to host-owned data made by the model: announced once it landed, with what it returned. */
  private async afterChange<T>(resource: HostResource, run: () => Promise<T>): Promise<T> {
    const result = await run();
    this.resourceChanged(resource);
    return result;
  }
  /** The same for a change that answers at once (an artifact saved from a page source). */
  private afterChangeSync<T>(resource: HostResource, run: () => T): T {
    const result = run();
    this.resourceChanged(resource);
    return result;
  }
  /** A Work project's text changed under the windows: the Projects page reads the list again, the open detail included. */
  private save() {
    this.store.set('sessions', this.metas);
  }
  meta(id: string) {
    const m = this.metas.find((x) => x.id === id);
    if (!m) throw new Error(`Unknown session ${id}`);
    return m;
  }
  private emitMeta(m: SessionMeta) {
    this.emit({ type: 'meta', sessionId: m.id, meta: { ...m } });
  }
  /** The branch can be switched under the session (by the agent or in a terminal): follow it, so the bar and diff name the real one. */
  private async syncBranch(m: SessionMeta) {
    if (m.kind !== 'code' || !m.branch) return;
    const current = await git.currentBranch(m.cwd);
    if (!current || current === 'HEAD' || current === m.branch) return;
    m.branch = current;
    this.save();
    this.emitMeta(m);
  }
  /** Entering a session brings its remotes up to date (hourly at most); the renderer re-reads the counts afterwards. */
  private async fetchRemotes(m: SessionMeta) {
    if (m.kind !== 'code') return;
    if (await git.fetchIfDue(m.cwd)) this.emit({ type: 'git_fetched', sessionId: m.id });
  }
  /** A session made on the host's own initiative (a scheduled task run): tell the renderer it exists. */
  announce(m: SessionMeta) {
    this.emitMeta(m);
  }
  isRunning(id: string) {
    return this.live.get(id)?.status === 'running';
  }
  /** Every session, archived ones included: the UI decides what to show. */
  list(): SessionSummary[] {
    return this.metas.map((m) => ({ ...m, status: this.live.get(m.id)?.status ?? 'idle' }));
  }

  // ------------------------------------------------------------ models

  private modelInfo(m: any): ModelInfo {
    return {
      provider: m.provider,
      id: m.id,
      name: this.officialModelNames.get(`${m.provider}\0${m.id}`) ?? m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      reasoning: m.reasoning,
      supportsFast: supportsFast(m, this.admin.fastCapability(modelKey(m.provider, m.id))),
      input: m.input,
      cost: m.cost,
    };
  }
  private findModel(id: string | null | undefined) {
    if (!id) return undefined;
    const [provider, ...rest] = id.split('/');
    return (
      this.models.getAvailableSnapshot().find((m) => m.provider === provider && m.id === rest.join('/')) ??
      this.models.getModel(provider, rest.join('/'))
    );
  }
  /** Models with working credentials (the availability check runs asynchronously). */
  async listModels() {
    const available = [...(await this.models.getAvailable())];
    // The offline demo model needs no credentials, so it never waits on availability checks.
    for (const m of this.models.getModels('demo'))
      if (!available.some((a) => a.provider === m.provider && a.id === m.id)) available.push(m);
    const models = available.map((m) => this.modelInfo(m));
    const settings = this.settings ?? SettingsManager.create(os.homedir(), this.agentDir);
    const provider = settings.getDefaultProvider(),
      model = settings.getDefaultModel();
    const fallback = models.find((m) => m.provider !== 'demo');
    const defaultModel =
      provider && model ? `${provider}/${model}` : fallback ? `${fallback.provider}/${fallback.id}` : null;
    return { models, defaultModel };
  }
  thinkingLevels(id: string | null): ThinkingLevel[] {
    const model = this.findModel(id);
    if (!model) return [];
    return getSupportedThinkingLevels(model) as ThinkingLevel[];
  }

  /** The user's own profile as Settings shows it (see `@shared/user-profile`). */
  userProfile(): string {
    return readUserProfile(this.opts.dataDir);
  }
  /** Replaces the profile; every session picks it up on its next turn. */
  saveUserProfile(text: string): string {
    return writeUserProfile(this.opts.dataDir, text);
  }

  // ------------------------------------------------------------ lifecycle

  /** A title passed by the caller is a user choice, unless it is marked as a placeholder (`autoName`). */
  private titleState(title: string | undefined, autoName: boolean | undefined, fallback: string) {
    const custom = typeof title === 'string' && title.trim();
    return {
      title: custom || fallback,
      autoName: autoName === true || !custom,
      titleLocked: Boolean(custom) && autoName !== true,
      autoNamed: false,
      nameAttempted: false,
    };
  }

  private readonly importingPr = new Map<
    string,
    { promise: Promise<FromPrResult>; progress: { stage: FromPrStage; requestIds: Set<string> } }
  >();

  async fromPr(
    url: string,
    projects: string[],
    parent: string | null,
    prefs: FromPrOptions,
    requestId: string,
  ): Promise<FromPrResult> {
    const id = parsePrUrl(url);
    const known = this.metas.find(
      (m) => !m.archived && m.kind === 'code' && (m.prBinding?.url ?? m.pr?.url)?.toLowerCase() === id.url,
    );
    if (known) return { kind: 'session', meta: known };
    const emit = (requestId: string, stage: FromPrStage) => this.emit({ type: 'pr_import', requestId, stage });
    const pending = this.importingPr.get(id.url);
    if (pending) {
      // The same PR may be opened in more than one window; each request sees the shared import's progress.
      pending.progress.requestIds.add(requestId);
      emit(requestId, pending.progress.stage);
      return pending.promise;
    }
    const progress = { stage: 'reading' as FromPrStage, requestIds: new Set([requestId]) };
    const report = (stage: FromPrStage) => {
      progress.stage = stage;
      for (const id of progress.requestIds) emit(id, stage);
    };
    const importOne = async (): Promise<FromPrResult> => {
      report('reading');
      const { source, title, draft } = await resolvePr(id);
      report('matching');
      let root = await findPrProject(projects, source);
      if (!root) {
        if (!parent) return { kind: 'folder', repo: source.baseRepo };
        report('cloning');
        root = await clonePrProject(parent, source);
      }
      report('fetching');
      const binding = await bindRemotes(root, source);
      const tips = await fetchPrTips(root, binding);
      report('creating');
      const meta = await this.create(
        { ...prefs, kind: 'code', projectPath: root, title: `#${id.num} · ${title}` },
        { binding, draft, ...tips },
      );
      return { kind: 'session', meta };
    };
    const promise = importOne().finally(() => this.importingPr.delete(id.url));
    this.importingPr.set(id.url, { promise, progress });
    return promise;
  }

  async create(
    opts: CreateSessionOptions,
    pr?: { binding: PrBinding; draft: boolean; tip: string; fork: string; baseBranch: string },
  ): Promise<SessionMeta> {
    const id = crypto.randomUUID();
    const slug = `${NAMES[Math.floor(Math.random() * NAMES.length)]}-${id.slice(0, 6)}`;
    const base = {
      id,
      model: opts.model ?? null,
      thinking: opts.thinking ?? null,
      ...(opts.fastModel &&
      opts.fastModel === opts.model &&
      supportsFast(this.findModel(opts.model), this.admin.fastCapability(opts.fastModel))
        ? { fastModel: opts.fastModel }
        : {}),
      mode: opts.mode || 'auto',
      outputStyle: opts.outputStyle || 'default',
      sessionFile: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pr: null,
      personaId: opts.personaId ?? null,
      ...(opts.knowledgeBaseIds?.length
        ? {
            knowledgeBaseIds: [...new Set(opts.knowledgeBaseIds)].filter((id) => this.knowledge.get(id) !== undefined),
          }
        : {}),
      ...(opts.parentId ? { parentId: opts.parentId } : {}),
    } satisfies Partial<SessionMeta>;
    let meta: SessionMeta;
    if (opts.kind === 'chat') {
      // Plain conversations have no project and no worktree: one folder of their own, under the app data.
      const cwd = path.join(appChatsDir(this.opts.dataDir), slug);
      fs.mkdirSync(cwd, { recursive: true });
      meta = {
        ...base,
        kind: 'chat',
        ...this.titleState(opts.title, opts.autoName, tr('chat.new')),
        projectPath: cwd,
        cwd,
        branch: null,
        baseBranch: null,
        baseCommit: null,
        worktree: false,
      };
    } else if (opts.kind === 'work') {
      // Work tasks run directly in the chosen folder (or a fresh scratch workspace); no worktree, no diff base.
      let cwd = opts.projectPath;
      if (!cwd) {
        cwd = path.join(appWorkDir(this.opts.dataDir), `${new Date().toISOString().slice(0, 10)}-${slug}`);
        fs.mkdirSync(cwd, { recursive: true });
      }
      meta = {
        ...base,
        kind: 'work',
        ...this.titleState(opts.title, opts.autoName, 'New task'),
        projectPath: cwd,
        cwd,
        scratch: !opts.projectPath,
        branch: null,
        baseBranch: null,
        baseCommit: null,
        worktree: false,
      };
    } else {
      const projectPath = opts.projectPath;
      if (!projectPath) throw new Error('Choose a project first');
      const root = await git.repoRoot(projectPath);
      const wantsWorktree = !!root && opts.worktree !== false && !opts.adoptPath;
      if (root && wantsWorktree && !pr) await git.fetchBase(root, opts.baseRef);
      const headCommit = root ? await git.head(root) : null;
      let baseRef = opts.baseRef;
      if (root && wantsWorktree && !baseRef && !pr) {
        const defaultRef = await git.defaultBranch(root);
        if (defaultRef) baseRef = defaultRef;
      }
      let baseCommit = headCommit;
      let cwd = projectPath;
      let branch = root ? await git.currentBranch(root) : null;
      let baseBranch = branch;
      let external = false;
      let worktreeSetup: SessionMeta['worktreeSetup'];
      if (root && headCommit && opts.adoptPath) {
        // The user's own worktree: work in it as it is, and diff against where it left the main branch.
        if (!fs.existsSync(opts.adoptPath)) throw new Error(`The worktree no longer exists: ${opts.adoptPath}`);
        cwd = opts.adoptPath;
        branch = await git.currentBranch(cwd);
        baseCommit = (await git.mergeBase(cwd, headCommit)) ?? (await git.head(cwd)) ?? headCommit;
        external = true;
      } else if (root && headCommit && opts.worktree !== false) {
        branch = `pi-desktop/${slug}`;
        if (pr) {
          baseBranch = pr.baseBranch;
          baseCommit = pr.fork;
        } else if (baseRef) {
          const from = await git.resolveRef(root, baseRef);
          if (!from) throw new Error(`Branch not found: ${baseRef}`);
          baseCommit = from;
          baseBranch = await git.branchName(root, baseRef);
        }
        // The root is configurable in Settings; existing sessions keep their recorded cwd.
        cwd = path.join(this.worktreeRoot(), `${path.basename(root)}-${slug}`);
        // git is slow here: the first start makes the worktree, so creating the session returns at once.
        worktreeSetup = { root, base: pr?.tip ?? baseCommit ?? headCommit };
      }
      meta = {
        ...base,
        kind: 'code',
        ...this.titleState(opts.title, opts.autoName, 'New session'),
        projectPath,
        cwd,
        branch,
        baseBranch,
        baseCommit,
        worktree: cwd !== projectPath,
        ...(pr
          ? {
              prBinding: pr.binding,
              ownedPrBranch: branch!,
              pr: { num: pr.binding.num, url: pr.binding.url, state: 'open', draft: pr.draft },
            }
          : {}),
        ...(external ? { external } : {}),
        ...(worktreeSetup ? { worktreeSetup } : {}),
      };
    }
    this.metas.unshift(meta);
    this.save();
    // Child sessions may start without a renderer RPC. Publish them before their first setup event.
    if (opts.parentId || pr) this.emitMeta(meta);
    // Warm up in the background so the agent is ready by the time the first message is sent.
    void this.ensure(id).catch(() => {});
    return meta;
  }

  /** The live session for `id`, starting pi for it on first use. */
  private ensure(id: string): Promise<Live> {
    const existing = this.live.get(id);
    if (existing && !existing.disposed) return Promise.resolve(existing);
    let opening = this.opening.get(id);
    if (!opening) {
      opening = this.start(id).finally(() => this.opening.delete(id));
      this.opening.set(id, opening);
    }
    return opening;
  }

  /** Where new Code-session worktrees go: the setting, or `<dataDir>/.worktree`. */
  private worktreeRoot() {
    const settings = this.store.get<Partial<Settings>>('settings', {});
    return resolveWorktreeDir(this.opts.dataDir, settings.worktreeDir);
  }

  /** Getting a session ready is slow (worktree, extensions, MCP): report each stage so the UI can show it. */
  private async start(id: string): Promise<Live> {
    const m = this.meta(id);
    if (m.archived) throw new Error('This session is archived');
    // Headless starts can auto-link; an 'ask' result is only actionable by an interactive client.
    if (m.kind === 'code') this.projects.resolveCode(m.projectPath);
    const steps: SetupStep[] = [];
    if (m.worktreeSetup)
      steps.push({ id: 'worktree', label: tr('ag.stepWorktree', { branch: m.branch ?? '' }), state: 'running' });
    steps.push({ id: 'agent', label: tr('ag.stepAgent'), state: m.worktreeSetup ? 'pending' : 'running' });
    const send = () => this.emit({ type: 'setup', sessionId: id, steps: steps.map((x) => ({ ...x })) });
    const report = (stage: SetupStep['id'], state: SetupStep['state'], detail?: string) => {
      const step = steps.find((x) => x.id === stage);
      if (step) Object.assign(step, { state, detail });
      send();
    };
    send();
    try {
      if (m.worktreeSetup) {
        await this.createWorktree(m);
        report('worktree', 'done');
        report('agent', 'running');
      }
      const live = await this.startRuntime(id, m);
      this.emit({ type: 'setup', sessionId: id, steps: null });
      return live;
    } catch (err) {
      const stage = steps.find((x) => x.state === 'running');
      if (stage) report(stage.id, 'error', err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  private async createWorktree(m: SessionMeta) {
    const setup = m.worktreeSetup;
    if (!setup || !m.branch) return;
    // A folder with its own .git is a worktree an earlier, interrupted start already made.
    if (!fs.existsSync(path.join(m.cwd, '.git'))) await git.addWorktree(setup.root, m.cwd, m.branch, setup.base);
    if (m.prBinding) await trackPrHead(m.cwd, m.branch, m.prBinding);
    delete m.worktreeSetup;
    this.save();
  }

  private async startRuntime(id: string, m: SessionMeta): Promise<Live> {
    if (!fs.existsSync(m.cwd)) throw new Error(`The session folder no longer exists: ${m.cwd}`);
    const live: Live = {
      id,
      // SAFETY: runtime is assigned immediately below before live is published or used.
      runtime: null as unknown as AgentSessionRuntime,
      kit: { mode: m.mode, profile: m.kind, outputStyle: m.outputStyle, allowed: new Set() },
      pending: new Map(),
      status: 'idle',
      generation: 0,
      historyBusy: false,
      disposed: false,
      tasks: new Map(),
      prAutomation: false,
      reviewedCalls: new Set(),
      outputPaths: new Set(),
      pendingOutputPaths: new Map(),
      pendingUndo: new Map(),
      scriptParents: new Set(),
      pendingScriptTools: new Map(),
    };
    const resumed = m.sessionFile && fs.existsSync(m.sessionFile);
    const sessionManager = resumed
      ? SessionManager.open(m.sessionFile!, undefined, m.cwd)
      : SessionManager.create(m.cwd);
    if (!resumed) sessionManager.appendSessionInfo(m.title);
    live.runtime = await createAgentSessionRuntime(this.factory(live), {
      cwd: m.cwd,
      agentDir: this.agentDir,
      sessionManager,
    });
    this.restoreOutputPaths(live);
    live.runtime.setRebindSession(() => this.bind(live));
    await this.bind(live);
    // A mode change during startup updates the metadata before this kit is reachable.
    live.kit.mode = m.mode;
    this.live.set(id, live);
    // Archived or deleted while it was starting: do not leave an agent behind.
    if (m.archived || !this.metas.includes(m)) {
      await this.dispose(id);
      throw new Error('This session was closed while it was starting');
    }
    this.startPrWatch(id);
    return live;
  }

  /** Remember one exact path without widening the session's general file scope. */
  private rememberOutput(live: Live, file: unknown) {
    if (typeof file !== 'string' || !file.trim()) return;
    live.outputPaths.add(path.resolve(this.meta(live.id).cwd, file));
  }

  /** Restore output paths from the transcript after the host or session was reopened. */
  private restoreOutputPaths(live: Live) {
    const manager = live.runtime.session.sessionManager;
    for (const entry of manager.getBranch()) {
      if (entry.type === 'custom' && entry.customType === NESTED_OUTPUT_ENTRY_TYPE)
        this.rememberOutput(live, (entry.data as NestedFileOutput).path);
    }
    const messages = [
      ...compactedMessages(manager),
      ...live.runtime.session.messages,
      ...omittedMessages(manager),
    ] as any[];
    const failed = new Set(
      messages
        .filter((message) => message?.role === 'toolResult' && message.isError && message.toolCallId)
        .map((message) => message.toolCallId),
    );
    for (const message of messages) {
      if (message?.role === 'toolResult' && message.toolName === PRESENT_FILES_TOOL && !message.isError) {
        for (const file of message.details?.files ?? []) this.rememberOutput(live, file?.path);
      }
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block?.type !== 'toolCall' || failed.has(block.id)) continue;
        const args =
          typeof block.arguments === 'string'
            ? (() => {
                try {
                  return JSON.parse(block.arguments);
                } catch {
                  return null;
                }
              })()
            : block.arguments;
        if (OUTPUT_TOOLS.has(block.name)) this.rememberOutput(live, args?.path);
        if (block.name === PRESENT_FILES_TOOL) {
          for (const file of Array.isArray(args?.files) ? args.files : []) this.rememberOutput(live, file?.path);
        }
      }
    }
  }

  /** The folders of the skills this session has loaded. */
  private skillFolders(id: string): string[] {
    const loader = this.live.get(id)?.runtime.session.resourceLoader;
    return loader ? loader.getSkills().skills.map((s) => path.dirname(s.filePath)) : [];
  }

  /** Where a Work session may touch files: its folder to write, and that plus the project's Code folders to read. */
  private workScope(id: string): WorkScope | undefined {
    const m = this.meta(id);
    if (m.kind !== 'work') return undefined;
    return {
      cwd: m.cwd,
      // Read fresh, so a folder linked on the Projects page applies to the next call.
      // Skills are read on the model's own initiative, so wherever the loaded ones live counts too (~/.agents/skills, an imported folder).
      readable: () => [
        ...(this.projects.workFolders().find((p) => p.path === m.projectPath)?.codeFolders ?? []),
        this.agentDir,
        ...this.skillFolders(id),
      ],
    };
  }

  /** Recreates cwd-bound services; runs for the first session and every replacement. */
  private factory(live: Live): CreateAgentSessionRuntimeFactory {
    return async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
      const m = this.meta(live.id);
      const chatMcp = m.kind === 'chat' ? customize.chatMcpAccess(this.customizeEnv(null)) : undefined;
      const projectTrusted = !hasTrustRequiringProjectResources(cwd) || this.trust.get(cwd) === true;
      const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted });
      // pi installs missing packages as the session starts, and stumbles on a half-cloned one.
      customize.healPackages({ agentDir, project: cwd, projectTrusted, claudeSkillsDeclined: false });
      const services = await createAgentSessionServices({
        cwd,
        agentDir,
        settingsManager,
        modelRuntime: this.models,
        resourceLoaderOptions: {
          extensionFactories: [
            createDesktopKit(this.kitHost(live, chatMcp?.allowsTool)),
            sessionGoal,
            desktopCodemode,
            createToolSearchExtension(),
            createMcpExtension(chatMcp ? { loadConfig: () => chatMcp.config } : undefined),
            createKnowledgeExtension({
              list: () => this.knowledge.list(),
              selected: () => this.meta(live.id).knowledgeBaseIds ?? [],
              // The base's own topK applies in chat too, not only in the search test.
              search: (ids, query, opts) => this.knowledge.search(ids, query, { signal: opts?.signal }),
              kind: () => this.meta(live.id).kind,
              write: (id, path, content) => this.knowledge.writeAgentFile(id, path, content),
              remove: (id, path) => this.knowledge.removeAgentFile(id, path),
            }),
          ],
          // Pi Desktop's own extensions; pi's <agentDir>/extensions still load as before.
          additionalExtensionPaths: [appExtensionsDir(this.opts.dataDir)],
          // The app's own skills (see `builtin-skills.ts`), on top of pi's folders and the project's.
          additionalSkillPaths: [appSkillsDir(this.opts.dataDir)],
          appendSystemPrompt:
            m.kind === 'work'
              ? [toolsPrompt, workPrompt, mathPrompt]
              : m.kind === 'chat'
                ? [
                    chatPrompt,
                    ...(chatMcp?.servers.length ? [tr('ag.chatMcp', { servers: chatMcp.servers.join(', ') })] : []),
                    mathPrompt,
                  ]
                : [
                    toolsPrompt,
                    ...(m.prBinding
                      ? [
                          tr('prstart.context', {
                            url: m.prBinding.url,
                            repo: m.prBinding.headRepo,
                            branch: m.prBinding.headBranch,
                            remote: m.prBinding.headRemote,
                          }),
                        ]
                      : []),
                    mathPrompt,
                  ],
        },
      });
      const created = await createAgentSessionFromServices({
        services,
        sessionManager,
        sessionStartEvent,
        model: this.findModel(m.model),
        thinkingLevel: m.thinking ?? undefined,
        tools: m.kind === 'chat' ? [...CHAT_TOOL_NAMES, ...(chatMcp?.toolAllowlist ?? [])] : EXTRA_TOOLS,
      });
      return { ...created, services, diagnostics: services.diagnostics };
    };
  }

  private storedSettings(): Settings {
    return normalizeSettings(this.store.get<Partial<Settings>>('settings', {}));
  }

  private kitHost(live: Live, chatMcpAllowsTool?: (name: string) => boolean): KitHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const hub = this;
    return {
      state: live.kit,
      cwd: this.meta(live.id).cwd,
      scope: hub.workScope(live.id),
      protectedPaths: [path.join(this.opts.dataDir, KB_DIR_NAME)],
      persona: {
        // Read fresh every turn: editing or removing the card applies to its sessions at once.
        card: () => hub.personas.get(hub.meta(live.id).personaId),
      },
      user: {
        // Read fresh every turn: saving the profile in Settings applies to the next message everywhere.
        text: () => userProfilePrompt(readUserProfile(hub.opts.dataDir)),
      },
      knowledge: {
        // Read fresh every turn, so attaching a base in the composer takes effect on the next message.
        prompt: () => hub.knowledgePrompt(hub.meta(live.id)),
        // The permission gate reads this before a write/delete tool reaches the user.
        writable: (base: string) => {
          const m = hub.meta(live.id);
          if (m.kind === 'chat') return false;
          const attached = m.knowledgeBaseIds ?? [];
          return hub.knowledge
            .list()
            .some(
              (item) =>
                attached.includes(item.id) && (item.name === base || item.id === base) && item.agentAccess === 'write',
            );
        },
      },
      review: (call, cwd, signal) => hub.reviewCall(live, call, cwd, signal),
      prAutomation: () => live.prAutomation && live.prTurnAllowed?.() === true,
      setCiWatch:
        live.kit.profile === 'code'
          ? (fixCi) => {
              this.update(live.id, { prAuto: { fixCi } }, 'agent');
            }
          : undefined,
      // Read for every command, so switching it on the Settings page applies without a new session.
      shellSession: () => {
        const mode = hub.storedSettings().shellSession;
        return SHELL_SESSION_MODES.includes(mode) ? mode : DEFAULT_SETTINGS.shellSession;
      },
      registerShell: (shell) => void (live.shell = shell ?? undefined),
      ask: (request, signal) => this.ask(live, request, signal),
      browser: this.opts.browser ? (command, signal) => this.opts.browser!(live.id, command, signal) : undefined,
      setMode: (mode) => this.applyMode(live.id, mode),
      runSubagent: (run) => this.runSubagent(live, run),
      // Chat cannot write files, so it has no deliverables to declare.
      present:
        hub.meta(live.id).kind === 'chat'
          ? undefined
          : (files) => {
              for (const file of files) this.rememberOutput(live, file.path);
              this.emit({ type: 'session_outputs', sessionId: live.id, files });
            },
      rename: (title) => void this.update(live.id, { title }),
      createSession: (task) => this.launchChild(live.id, task, live.workspaceDefaults),
      peers: {
        list: (scope, query) => this.peerList(live.id, scope, query),
        hints: (task) => {
          if (!hub.storedSettings().sessionPeerHints) return undefined;
          const { title, description } = hub.meta(live.id);
          return formatPeerHints(`${task} ${title} ${description ?? ''}`, hub.peerList(live.id));
        },
        read: (id, limit) => ({ lines: this.peerRead(live.id, id, limit), title: this.meta(id).title }),
        send: (id, text) => this.peerSend(live.id, id, text),
      },
      history: {
        search: (query, limit) => {
          const file = live.runtime.session.sessionFile;
          return file && fs.existsSync(file) ? searchTranscript(file, query, limit) : [];
        },
      },
      agents: () => loadAgents(appAgentsDir(this.opts.dataDir)),
      mcpServers: () => this.mcpServerNames(live.id),
      chatMcpAllowsTool,
      get schedule(): ScheduleHost | undefined {
        const scheduler = hub.scheduler;
        if (!scheduler || !hub.storedSettings().aiSchedule) return undefined;
        const m = hub.meta(live.id);
        return {
          list: () => scheduler.list(),
          save: (draft) => scheduler.save(draft),
          setEnabled: (id, enabled) => scheduler.setEnabled(id, enabled),
          remove: (id) => scheduler.remove(id),
          runNow: (id) => scheduler.runNow(id),
          defaults: { kind: m.kind, projectPath: m.scratch ? null : m.projectPath },
        };
      },
      get customize(): CustomizeHost | undefined {
        if (!hub.storedSettings().aiCustomize) return undefined;
        const project = hub.meta(live.id).projectPath;
        const c = hub.customize;
        return {
          list: () => c.list(project),
          createSkill: (draft) => hub.afterChange('customize', () => c.createSkill(draft, project)),
          setSkillDisabled: (file, disabled) =>
            hub.afterChange('customize', () => c.setSkillDisabled(file, disabled, project)),
          saveConnector: (draft) => hub.afterChange('customize', () => c.saveConnector(draft, project)),
          setConnectorEnabled: (name, scope, enabled) =>
            hub.afterChange('customize', () => c.setConnectorEnabled(name, scope, enabled, project)),
          removeConnector: (name, scope) => hub.afterChange('customize', () => c.removeConnector(name, scope, project)),
          clearConnectorOverride: (name) => hub.afterChange('customize', () => c.clearConnectorOverride(name, project)),
          installPlugin: (source, scope) => hub.afterChange('customize', () => c.installPlugin(source, scope, project)),
          removePlugin: (source, scope) => hub.afterChange('customize', () => c.removePlugin(source, scope, project)),
          // The package lands in the app's own folder; installing it right after is the tool's job.
          scaffoldPlugin: async (input) => scaffoldPlugin({ dataDir: hub.opts.dataDir, ...input }),
        };
      },
      web: this.web,
      pets: {
        list: () => listPets(appPetsDir(this.opts.dataDir)),
        save: (raw) => savePet(appPetsDir(this.opts.dataDir), raw),
        remove: (id) => removePet(appPetsDir(this.opts.dataDir), id),
      },
      get settings(): SettingsHost | undefined {
        if (!hub.storedSettings().aiSettings) return undefined;
        return {
          get: () => hub.storedSettings(),
          petIds: () => [...BUILTIN_PET_IDS, ...listPets(appPetsDir(hub.opts.dataDir)).map((p) => p.id)],
          // The main process watches this file and applies the change (theme, windows) like a click on the Settings page.
          save: (patch) => hub.store.set('settings', { ...hub.store.get<Partial<Settings>>('settings', {}), ...patch }),
        };
      },
      artifacts: {
        list: () => hub.artifacts.list(),
        save: (input) => hub.afterChangeSync('artifacts', () => hub.artifacts.save(input)),
        publish: (id) => hub.afterChange('artifacts', () => hub.artifacts.publish(id)),
        unpublish: (id) => hub.afterChange('artifacts', () => hub.artifacts.unpublish(id)),
        remove: (id, unpublish) => hub.afterChange('artifacts', () => hub.artifacts.remove(id, unpublish)),
        storageReady: () => hub.storage.info().ready,
      },
      get project(): KitHost['project'] {
        const m = hub.meta(live.id);
        if (m.scratch) return undefined;
        if (m.kind === 'code') {
          // Resolve per turn AND per write: a live worktree session can be rebound without reloading.
          const owner = () => hub.projects.owner(m.projectPath);
          return {
            context: () => projectContext(owner(), m.kind),
            codeFolders: () => [],
            remember: (input) => {
              const p = owner();
              if (!p) throw new Error('This code folder has no linked Work project.');
              return remember(hub.projects, p.path, m.kind, input);
            },
          };
        }
        const dir = m.projectPath;
        const find = () => hub.projects.workFolders().find((p) => p.path === dir);
        const project: NonNullable<KitHost['project']> = {
          context: () => projectContext(find(), m.kind),
          codeFolders: () => find()?.codeFolders ?? [],
          remember: (input) => remember(hub.projects, dir, m.kind, input),
        };
        // What the Projects page edits, behind its switch under Settings → AI 工具.
        if (hub.storedSettings().aiProject) {
          project.manage = {
            get: () => {
              const found = find();
              if (!found) throw new Error('This folder is no longer a Work project, so there is nothing to show.');
              return found;
            },
            update: (patch) => editProject(hub.projects, dir, patch),
          };
        }
        return project;
      },
      taskUpdate: (update) => {
        if (!live.disposed) this.emit({ type: 'task', sessionId: live.id, update });
      },
      trackTask: (id, stop) => {
        live.tasks.set(id, stop);
        return () => void live.tasks.delete(id);
      },
    };
  }

  /** Subscribe to the current AgentSession and attach the desktop UI to its extensions. */
  private async bind(live: Live) {
    const session = live.runtime.session;
    live.unsubscribe?.();
    live.unsubscribe = session.subscribe((event) => this.onEvent(live, event));
    await session.bindExtensions({
      uiContext: this.uiContext(live),
      mode: 'rpc',
      commandContextActions: {
        waitForIdle: () => live.runtime.session.waitForIdle(),
        newSession: async (options) => live.runtime.newSession(options),
        fork: async (entryId, forkOptions) => ({
          cancelled: (await live.runtime.fork(entryId, forkOptions)).cancelled,
        }),
        navigateTree: async (targetId, options) => ({
          cancelled: (await live.runtime.session.navigateTree(targetId, options)).cancelled,
        }),
        switchSession: async (sessionPath, options) => live.runtime.switchSession(sessionPath, options),
        reload: async () => this.reload(live.id),
      },
      shutdownHandler: () => {},
      onError: (err) =>
        this.emit({ type: 'extension_error', sessionId: live.id, error: `${err.extensionPath}: ${err.error}` }),
    });
    const m = this.meta(live.id);
    if (session.sessionFile && m.sessionFile !== session.sessionFile) {
      m.sessionFile = session.sessionFile;
      this.save();
    }
  }

  private onEvent(live: Live, event: any) {
    const m = this.metas.find((x) => x.id === live.id);
    if (!m) return;
    if (event.type === 'tool_execution_start' && OUTPUT_TOOLS.has(event.toolName) && event.toolCallId) {
      const file = event.args?.path ?? event.args?.file_path;
      if (typeof file === 'string') {
        live.pendingOutputPaths.set(event.toolCallId, file);
        const absolute = path.resolve(m.cwd, file);
        const relative = path.relative(path.resolve(m.cwd), absolute);
        if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
          // Parallel calls can both start before either writes. Share the baseline only
          // while they overlap; a later, independent edit must snapshot the disk afresh.
          const overlap = [...live.pendingUndo.values()].find((other) => path.relative(other.path, absolute) === '');
          live.pendingUndo.set(event.toolCallId, overlap ?? { path: absolute, before: snapshotFile(absolute) });
        }
      }
    }
    if (event.type === 'tool_execution_end' && OUTPUT_TOOLS.has(event.toolName) && event.toolCallId) {
      const file = live.pendingOutputPaths.get(event.toolCallId);
      const pending = live.pendingUndo.get(event.toolCallId);
      if (!event.isError) {
        this.rememberOutput(live, file ?? event.args?.path ?? event.args?.file_path);
        if (pending) {
          const record: UndoRecord = {
            toolCallId: event.toolCallId,
            path: pending.path,
            before: pending.before,
            after: snapshotFile(pending.path),
          };
          live.runtime.session.sessionManager.appendCustomEntry(UNDO_ENTRY_TYPE, record);
          pending.before = record.after;
          if (event.parentToolCallId) event = { ...event, fileOutput: fileOutput(record, m) };
        } else if (event.parentToolCallId && file) {
          const output: NestedFileOutput = { toolCallId: event.toolCallId, path: file, kind: event.toolName };
          live.runtime.session.sessionManager.appendCustomEntry(NESTED_OUTPUT_ENTRY_TYPE, output);
          event = { ...event, fileOutput: output };
        }
      }
      live.pendingOutputPaths.delete(event.toolCallId);
      live.pendingUndo.delete(event.toolCallId);
    }

    if (event.type === 'tool_execution_start') {
      if (event.toolName === CODEMODE_TOOL) live.scriptParents.add(event.toolCallId);
      if (live.scriptParents.has(event.parentToolCallId) && hasScriptToolRow(event.toolName)) {
        live.pendingScriptTools.set(event.toolCallId, {
          parentToolCallId: event.parentToolCallId,
          args: event.args ?? {},
        });
      }
    } else if (event.type === 'tool_execution_end') {
      live.scriptParents.delete(event.toolCallId);
      const started = live.pendingScriptTools.get(event.toolCallId);
      if (started) {
        live.pendingScriptTools.delete(event.toolCallId);
        live.runtime.session.sessionManager.appendCustomEntry(
          SCRIPT_TOOL_ENTRY,
          scriptToolResult(event, started.parentToolCallId, started.args),
        );
      }
    }

    if (event.type === 'agent_start') {
      this.abortSuggestion(live.id);
      this.setStatus(live, 'running');
    }
    if (event.type === 'agent_settled') {
      live.scriptParents.clear();
      live.pendingScriptTools.clear();
      this.finishMetadataTurn(live, m, event.aborted);
      this.setStatus(live, 'idle');
      m.updatedAt = Date.now();
      this.save();
      // The sidebar orders sessions by recency: without this the order only catches up on a window reload.
      this.emitMeta(m);
    }
    if (event.type === 'session_info_changed' && event.name && event.name !== m.title) {
      Object.assign(m, { title: event.name, autoName: false, titleLocked: true });
      this.save();
      this.emitMeta(m);
    }
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const turn = live.metadataTurn;
      const { stopReason, content } = event.message;
      const text = stopReason === 'error' || stopReason === 'aborted' ? '' : prediction.contentText(content);
      // agent_settled persists and publishes this along with the other session metadata.
      if (text.trim()) m.lastResponseAt = Date.now();
      if (turn && (stopReason === 'error' || stopReason === 'aborted')) turn.progress = undefined;
      else if (turn) {
        const progress = naming.progressText(text);
        if (progress) {
          turn.progress = progress;
          if (
            stopReason === 'toolUse' &&
            !turn.checkpoint &&
            Date.now() - turn.startedAt >= naming.CHECKPOINT_AFTER_MS
          ) {
            turn.checkpoint = progress;
            this.refreshMetadata(live, m, turn.task, progress, turn.titleSource);
          }
        }
      }
    }
    // Track only delivered prompts, not follow-ups still in the queue. pi persists
    // message_end after notifying listeners; defer the UI event for its durable ID.
    if (event.type === 'message_end' && event.message.role === 'user') {
      this.beginMetadataTurn(live, m, event.message.content);
      queueMicrotask(() => {
        if (live.disposed) return;
        const entry = live.runtime.session.sessionManager.getLeafEntry();
        const entryId = entry?.type === 'message' && entry.message === event.message ? entry.id : undefined;
        this.emit({ type: 'pi', sessionId: live.id, event: { ...event, message: { ...event.message, entryId } } });
      });
      return;
    }
    const wire = toWireEvent(event);
    if (wire) this.emit({ type: 'pi', sessionId: live.id, event: wire });
  }

  private setStatus(live: Live, status: 'idle' | 'running') {
    if (status === 'idle') {
      live.prAutomation = false;
      live.prTurnAllowed = undefined;
    }
    if (live.status === status) return;
    live.status = status;
    this.emit({ type: 'status', sessionId: live.id, status });
    // A turn may have pushed commits: look at the PR soon, and deliver anything that waited.
    if (status === 'idle') this.kickPrWatch(live.id, 2_000);
  }

  // ------------------------------------------------------------ interactive requests

  private ask(live: Live, request: UiRequestInput, signal?: AbortSignal): Promise<UiResponse> {
    if (live.disposed || signal?.aborted) return Promise.resolve({ cancelled: true });
    const id = crypto.randomUUID();
    const full = { ...request, id } as UiRequest;
    return new Promise((resolve) => {
      const onAbort = () => done({ cancelled: true }, 'cancelled');
      const done = (response: UiResponse, label: string) => {
        if (!live.pending.has(id)) return;
        live.pending.delete(id);
        signal?.removeEventListener('abort', onAbort);
        this.emit({ type: 'ui_resolved', sessionId: live.id, requestId: id, label });
        resolve(response);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      live.pending.set(id, { request: full, done });
      this.emit({ type: 'ui_request', sessionId: live.id, request: full });
    });
  }

  respond(id: string, requestId: string, response: UiResponse) {
    const pending = this.live.get(id)?.pending.get(requestId);
    if (!pending) return;
    const label = response.cancelled
      ? 'cancelled'
      : response.answers
        ? 'Answered'
        : (response.value ?? (response.confirmed === undefined ? 'OK' : response.confirmed ? 'Yes' : 'No'));
    pending.done(response, label);
  }

  private cancelPending(live: Live) {
    // A copy: done() removes the entry from `live.pending`.
    // oxlint-disable-next-line unicorn/no-useless-spread
    for (const p of [...live.pending.values()]) p.done({ cancelled: true }, 'cancelled');
  }

  /** What ctx.ui means for pi extensions inside the desktop: dialogs become transcript cards. */
  private uiContext(live: Live): ExtensionUIContext {
    // Extensions sometimes style text through ctx.ui.theme; plain text is right for the desktop.
    const theme = new Proxy(
      {},
      { get: (_t, prop) => (prop === 'name' ? 'pi-desktop' : (...args: unknown[]) => args[args.length - 1]) },
    );
    const ui: Omit<Partial<ExtensionUIContext>, 'theme'> & { theme: unknown } = {
      theme,
      select: async (title, options, opts) =>
        (await this.ask(live, { kind: 'select', title, options }, opts?.signal)).value,
      confirm: async (title, message, opts) =>
        !!(await this.ask(live, { kind: 'confirm', title, message }, opts?.signal)).confirmed,
      input: async (title, placeholder, opts) => {
        const r = await this.ask(live, { kind: 'input', title, placeholder }, opts?.signal);
        return r.cancelled ? undefined : r.value;
      },
      editor: async (title, prefill) => {
        const r = await this.ask(live, { kind: 'editor', title, prefill });
        return r.cancelled ? undefined : r.value;
      },
      notify: (message, type) => this.emit({ type: 'notify', sessionId: live.id, message, level: type ?? 'info' }),
      onTerminalInput: () => () => {},
      setStatus: () => {},
      setWorkingMessage: () => {},
      setWorkingVisible: () => {},
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setWidget: () => {},
      setFooter: () => {},
      setHeader: () => {},
      setTitle: () => {},
      custom: async () => undefined as never,
      pasteToEditor: (text) => this.emit({ type: 'editor_text', sessionId: live.id, text }),
      setEditorText: (text) => this.emit({ type: 'editor_text', sessionId: live.id, text }),
      getEditorText: () => '',
      addAutocompleteProvider: () => {},
      setEditorComponent: () => {},
      getEditorComponent: () => undefined,
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({ success: false, error: 'Themes are not supported in Pi Desktop' }),
      getToolsExpanded: () => false,
      setToolsExpanded: () => {},
    };
    // SAFETY: RPC implements the supported UI callbacks above; TUI-only callbacks are inert.
    return ui as unknown as ExtensionUIContext;
  }

  // ------------------------------------------------------------ subagent

  /** Suggestions for an agent's tool allowlist. */
  toolOptions(): ToolOption[] {
    const tools = new Map<string, string>([
      ['read', tr('ag.toolRead')],
      ['grep', tr('ag.toolGrep')],
      ['find', tr('ag.toolFind')],
      ['ls', tr('ag.toolLs')],
      [process.platform === 'win32' ? 'powershell' : 'bash', tr('ag.toolShell')],
    ]);
    for (const live of this.live.values()) {
      for (const t of live.runtime.session.getAllTools()) {
        if (!t.name.startsWith('pidesk_'))
          tools.set(t.name, tools.get(t.name) || (t.description ?? '').split('\n')[0].slice(0, 120));
      }
    }
    return [...tools].map(([name, description]) => ({ name, description }));
  }
  agentCatalog() {
    return agentCatalog(appAgentsDir(this.opts.dataDir));
  }
  saveAgent(draft: AgentDraft) {
    return saveAgent(appAgentsDir(this.opts.dataDir), draft);
  }
  removeAgent(name: string) {
    return removeAgent(appAgentsDir(this.opts.dataDir), name);
  }

  /** Where the Customize page reads and writes: pi's agent dir plus the selected project. */
  customizeEnv(project: string | null): customize.CustomizeEnv {
    const dir = project && fs.existsSync(project) ? project : null;
    return {
      agentDir: this.agentDir,
      project: dir,
      projectTrusted: !!dir && (!hasTrustRequiringProjectResources(dir) || this.trust.get(dir) === true),
      claudeSkillsDeclined: this.store.get<boolean>(CLAUDE_SKILLS_DECLINED, false),
      mcpTools: (server) => this.mcpToolList(server),
    };
  }

  /** MCP tools a server offers: from connected sessions, falling back to the last tools seen. */
  private mcpToolList(server: string): ConnectorTool[] {
    const namespace = `mcp__${server.replace(/-/g, '_')}`;
    const prefix = `${namespace}__`;
    const found = new Map<string, ConnectorTool>();
    for (const live of this.live.values()) {
      for (const tool of live.runtime.session.getAllTools()) {
        if (tool.exposure === 'hidden') continue;
        if (tool.namespace?.name !== namespace && !tool.name.startsWith(prefix)) continue;
        const name = tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name;
        if (!found.has(name)) found.set(name, { name, description: tool.description ?? '' });
      }
    }
    const cache = this.store.get<Record<string, ConnectorTool[]>>('mcpTools', {});
    if (found.size) {
      const next = [...found.values()];
      if (JSON.stringify(cache[server] ?? null) !== JSON.stringify(next))
        this.store.set('mcpTools', { ...cache, [server]: next });
      return next;
    }
    return cache[server] ?? [];
  }

  /** Enabled MCP servers configured for the folder this session runs in. */
  private mcpServerNames(id: string): string[] {
    const cwd = this.live.get(id)?.runtime.session.sessionManager.getCwd() ?? this.meta(id).projectPath;
    if (!cwd) return [];
    const env = this.customizeEnv(cwd);
    return customize.mcpServerNames(env.projectTrusted ? env : { ...env, project: null }, { enabledOnly: true });
  }
  /**
   * The desktop plugins of the configured packages. Only manifests and the on/off registry live here;
   * their code starts loading with the host entries, and only for the ones this reports as ready.
   * Built on first use: the registry file lives in the data folder the constructor receives.
   */
  private pluginsService: DesktopPlugins | null = null;
  get plugins(): DesktopPlugins {
    return (this.pluginsService ??= new DesktopPlugins({
      file: appPluginsFile(this.opts.dataDir),
      packages: (project) => customize.configuredPackages(this.customizeEnv(project)),
    }));
  }
  /** The running host entries of the plugins: their code, not their manifests. */
  private pluginHostsService: PluginHosts | null = null;
  get pluginHosts(): PluginHosts {
    return (this.pluginHostsService ??= new PluginHosts({
      dataDir: appPluginDataDir(this.opts.dataDir),
      decision: (id) => this.plugins.decision(id),
      emit: (event) => this.emit(event),
    }));
  }
  customize = {
    list: (project: string | null) => customize.catalog(this.customizeEnv(project)),
    connectors: (project: string | null) => customize.connectors(this.customizeEnv(project)),
    importClaudeSkills: (project: string | null) => customize.importClaudeSkills(this.customizeEnv(project)),
    dismissClaudeSkills: (project: string | null) => {
      this.store.set(CLAUDE_SKILLS_DECLINED, true);
      return customize.catalog(this.customizeEnv(project));
    },
    setSkillDisabled: (file: string, disabled: boolean, project: string | null) =>
      customize.setSkillDisabled(this.customizeEnv(project), file, disabled),
    createSkill: (draft: SkillDraft, project: string | null) =>
      customize.createSkill(this.customizeEnv(project), draft),
    createPrompt: (draft: PromptDraft, project: string | null) =>
      customize.createPrompt(this.customizeEnv(project), draft),
    deletePrompt: (file: string, project: string | null) => customize.deletePrompt(this.customizeEnv(project), file),
    saveConnector: (draft: ConnectorDraft, project: string | null) =>
      customize.saveConnector(this.customizeEnv(project), draft),
    setConnectorEnabled: (name: string, scope: 'user' | 'project', enabled: boolean, project: string | null) =>
      customize.setConnectorEnabled(this.customizeEnv(project), name, scope, enabled),
    removeConnector: (name: string, scope: 'user' | 'project', project: string | null) =>
      customize.removeConnector(this.customizeEnv(project), name, scope),
    clearConnectorOverride: (name: string, project: string | null) =>
      customize.clearConnectorOverride(this.customizeEnv(project), name),
    deleteSkill: (file: string, project: string | null) => customize.deleteSkill(this.customizeEnv(project), file),
    removeSkillRepo: (repo: string, project: string | null) =>
      customize.removeSkillRepo(this.customizeEnv(project), repo),
    installSkillRepo: (repo: string, subdir: string, project: string | null) =>
      customize.installSkillRepo(this.customizeEnv(project), repo, subdir),
    installPlugin: (source: string, scope: 'user' | 'project', project: string | null) =>
      customize.installPlugin(this.customizeEnv(project), source, scope),
    removePlugin: (source: string, scope: 'user' | 'project', project: string | null) =>
      customize.removePlugin(this.customizeEnv(project), source, scope),
    updatePlugins: (source: string | null, project: string | null) =>
      customize.updatePlugins(this.customizeEnv(project), source),
    pluginResources: (source: string, scope: 'user' | 'project', project: string | null) =>
      customize.pluginResources(this.customizeEnv(project), source, scope),
    setPluginResource: (
      source: string,
      scope: 'user' | 'project',
      resource: PluginResource,
      enabled: boolean,
      project: string | null,
    ) => customize.setPluginResource(this.customizeEnv(project), source, scope, resource, enabled),
  };

  /** A read-only, in-memory session with a fresh context (desktop-kit's `task` tool). */
  private async runSubagent(live: Live, run: SubagentRun) {
    const cwd = run.ctx.cwd;
    const stats = { commands: 0, reads: 0, searches: 0, failed: 0 };
    const progress: SubagentProgress = {
      startedAt: Date.now(),
      tokens: 0,
      toolUses: 0,
      activity: 'Starting',
      steps: [],
    };
    const report = () => run.onProgress({ ...stats }, { ...progress, steps: progress.steps.slice(-200) });
    // Stopped with the whole turn (run.signal) or on its own from the Background tasks panel.
    const stop = new AbortController();
    live.tasks.set(run.id, stop);
    const onAbort = () => stop.abort();
    run.signal?.addEventListener('abort', onAbort, { once: true });
    let text = '';
    try {
      const agents = loadAgents(appAgentsDir(this.opts.dataDir));
      const agent = agents.find((a) => a.name === run.agent) ?? agents[0];
      const kit: KitState = {
        mode: live.kit.mode,
        profile: live.kit.profile,
        outputStyle: 'default',
        allowed: new Set(),
      };
      const projectTrusted = !hasTrustRequiringProjectResources(cwd) || this.trust.get(cwd) === true;
      const settingsManager = SettingsManager.create(cwd, this.agentDir, { projectTrusted });
      const mcpEnv: customize.CustomizeEnv = {
        agentDir: this.agentDir,
        project: projectTrusted ? cwd : null,
        projectTrusted,
        claudeSkillsDeclined: false,
      };
      let mcpNames: string[] | undefined;
      if (run.mcp !== undefined) {
        const requested = [...new Set(run.mcp.map((name) => String(name).trim()).filter(Boolean))];
        const enabled = new Set(customize.mcpServerNames(mcpEnv, { enabledOnly: true }));
        const missing = requested.filter((name) => !enabled.has(name));
        if (missing.length)
          throw new Error(
            tr('ag.mcpNotAvailable', {
              names: missing.join(', '),
              available: [...enabled].join(', ') || '-',
            }),
          );
        mcpNames = requested;
      }
      const mcpConfig = customize.subagentMcpConfig(mcpEnv, mcpNames);
      const resourceLoader = new DefaultResourceLoader({
        cwd,
        agentDir: this.agentDir,
        settingsManager,
        // Read the parent's approval settings live (mode, grants and auto reviewer). The subagent
        // gets the same permission behavior; new grants stay local, and questions and prompts go to the parent.
        extensionFactories: [
          createDesktopKit({
            state: kit,
            parentPermissions: live.kit,
            scope: this.workScope(live.id),
            protectedPaths: [path.join(this.opts.dataDir, KB_DIR_NAME)],
            review: (call, cwd, signal) => this.reviewCall(live, call, cwd, signal),
            ask: (request, signal) => this.ask(live, request, signal),
          }),
          createToolSearchExtension(),
          createMcpExtension({ loadConfig: () => mcpConfig }),
        ],
        appendSystemPrompt: [agentPrompt(agent)],
      });
      await resourceLoader.reload();
      const { session } = await createAgentSession({
        cwd,
        agentDir: this.agentDir,
        modelRuntime: this.models,
        model: (agent.model && this.findModel(agent.model)) || run.ctx.model,
        resourceLoader,
        settingsManager,
        sessionManager: SessionManager.inMemory(cwd),
        tools: agent.tools ?? EXTRA_TOOLS,
      });
      // Its requests carry its own session id; they are the subagent's, not the main session's.
      this.requests.tagSession(session.sessionId, {
        origin: REQUEST_ORIGIN.subagent,
        subagent: agent.name,
        session: live.id,
      });
      const abortSession = () => void session.abort();
      stop.signal.addEventListener('abort', abortSession, { once: true });
      try {
        await session.bindExtensions({});
        session.subscribe((event: any) => {
          if (event.type === 'tool_execution_start') {
            const { label, activity } = subagentStepLabel(event.toolName, event.args);
            progress.toolUses++;
            progress.activity = activity;
            progress.steps.push({ kind: 'tool', id: event.toolCallId, name: event.toolName, label, status: 'running' });
            report();
          }
          if (event.type === 'tool_execution_end') {
            if (event.toolName === 'bash') stats.commands++;
            else if (event.toolName === 'read') stats.reads++;
            else stats.searches++;
            if (event.isError) stats.failed++;
            const step = progress.steps.find((x) => x.kind === 'tool' && x.id === event.toolCallId);
            if (step?.kind === 'tool') step.status = event.isError ? 'err' : 'done';
            progress.activity = 'Thinking';
            report();
          }
          if (event.type === 'message_end' && event.message?.role === 'assistant') {
            progress.tokens += Number(event.message.usage?.output) || 0;
            const t = (event.message.content ?? [])
              .filter((c: any) => c.type === 'text')
              .map((c: any) => c.text)
              .join('');
            if (t) {
              text = t;
              progress.steps.push({ kind: 'text', text: t.length > 4000 ? `${t.slice(0, 4000)}…` : t });
            }
            report();
          }
        });
        if (!stop.signal.aborted) await session.prompt(run.prompt);
      } finally {
        stop.signal.removeEventListener('abort', abortSession);
        // `dispose()` alone skips the shutdown handlers, so the subagent's shell and MCP servers
        // would outlive it — on Windows that shell's folder cannot be deleted (EBUSY).
        await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' }).catch(() => {});
        session.dispose();
        this.requests.untagSession(session.sessionId);
      }
    } finally {
      run.signal?.removeEventListener('abort', onAbort);
      live.tasks.delete(run.id);
    }
    progress.endedAt = Date.now();
    progress.activity = stop.signal.aborted ? 'Stopped' : 'Done';
    report();
    if (stop.signal.aborted && !run.signal?.aborted)
      throw new Error('The user stopped this subagent from the Background tasks panel.');
    return text;
  }

  /** Stop one running subagent; the parent turn carries on with an error result. */
  stopTask(id: string, toolCallId: string) {
    const task = this.live.get(id)?.tasks.get(toolCallId);
    task?.abort();
    return !!task;
  }

  // ------------------------------------------------------------ open / prompt

  async open(id: string): Promise<OpenSessionResult> {
    const live = await this.ensure(id);
    const session = live.runtime.session;
    return {
      meta: { ...this.meta(id) },
      messages: this.messagesWithIds(session, this.meta(id)),
      queuedPeers: queuedPeerMessages(session.getFollowUpMessages()),
      ...this.stateOf(session),
      isStreaming: session.isStreaming,
      isCompacting: session.isCompacting,
      hiddenMessages: this.compactedMessages(session).length,
      handoffMessages: this.omittedMessages(session).length,
      pending: [...live.pending.values()].map((p) => p.request),
    };
  }

  /**
   * What a view coming back to the session needs to be current, read without its transcript or starting it.
   * Null when the host holds nothing beyond the meta (an event carries the rest).
   */
  sessionState(id: string): SessionState | null {
    const live = this.live.get(id);
    return live && !live.disposed ? this.stateOf(live.runtime.session) : null;
  }

  private stateOf(session: AgentSession): SessionState {
    return {
      model: session.model ? `${session.model.provider}/${session.model.id}` : null,
      thinking: session.thinkingLevel as ThinkingLevel,
      levels: session.getAvailableThinkingLevels() as ThinkingLevel[],
      stats: this.statsOf(session),
    };
  }

  /** The messages the latest compaction summarized away: still in the session file, no longer in the model's context. */
  private compactedMessages(session: AgentSession): AgentMessage[] {
    return compactedMessages(session.sessionManager);
  }

  private messagesWithIds(session: AgentSession, meta: SessionMeta) {
    const ids = new Map<number, string[]>();
    const todosAfter = new Map<string, AgentMessage[]>();
    let assistantCallId: string | undefined;
    for (const projected of session.sessionManager.buildSessionProjection().entries) {
      const entry = projected.sourceEntry;
      // Todo entries are written while tools run, after their assistant message and before tool results.
      if (entry.type === 'custom' && assistantCallId) {
        const updates = todoMessage(entry);
        if (updates.length) {
          const list = todosAfter.get(assistantCallId) ?? [];
          list.push(...updates);
          todosAfter.set(assistantCallId, list);
        }
      }
      if (entry.type !== 'message') continue;
      if (entry.message.role === 'assistant') {
        assistantCallId = projected.messages
          .find((message) => message.role === 'assistant')
          ?.content.find((block) => block.type === 'toolCall')?.id;
      }
      if (entry.message.role !== 'user') continue;
      assistantCallId = undefined;
      for (const message of projected.messages) {
        if (message.role !== 'user') continue;
        const list = ids.get(message.timestamp) ?? [];
        list.push(projected.sourceEntry.id);
        ids.set(message.timestamp, list);
      }
    }
    // SAFETY: the wire contract reads a subset of SDK messages; their content
    // blocks are structured-cloneable despite SDK interfaces lacking index signatures.
    const messages = session.messages.map((message) =>
      message.role === 'user' ? { ...message, entryId: ids.get(message.timestamp)?.shift() } : message,
    ) as unknown as OpenSessionResult['messages'];
    // Nested calls have no messages of their own. Join committed writes to their visible
    // assistant call via pi's <parent id>/<n> ids. The journal survives truncated SDK args,
    // failed scripts and reopening while a script is still running.
    const owners = new Map<string, AgentMessage>();
    for (const message of messages) {
      if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
      for (const block of message.content) if (block.type === 'toolCall' && block.id) owners.set(block.id, message);
    }
    const byMessage = new Map<AgentMessage, NestedFileOutput[]>();
    for (const entry of session.sessionManager.getBranch()) {
      if (
        entry.type !== 'custom' ||
        (entry.customType !== UNDO_ENTRY_TYPE && entry.customType !== NESTED_OUTPUT_ENTRY_TYPE)
      )
        continue;
      const record = entry.data as UndoRecord | NestedFileOutput;
      let id = record.toolCallId;
      if (owners.has(id)) continue; // Direct calls already have a transcript row.
      while (/\/\d+$/.test(id)) {
        id = id.slice(0, id.lastIndexOf('/'));
        const owner = owners.get(id);
        if (!owner) continue;
        const outputs = byMessage.get(owner) ?? [];
        outputs.push('before' in record ? fileOutput(record, meta) : record);
        byMessage.set(owner, outputs);
        break;
      }
    }
    return withScriptTools(
      session.sessionManager,
      messages.flatMap((message) => {
        if (message.role !== 'assistant' || !Array.isArray(message.content)) return [message];
        const id = message.content.find((block) => block.type === 'toolCall')?.id;
        const outputs = byMessage.get(message);
        return [
          outputs ? { ...message, nestedFileOutputs: outputs } : message,
          ...(id ? (todosAfter.get(id) ?? []) : []),
        ];
      }),
    );
  }

  private undoFilesForRewind(live: Live, targetId: string) {
    const manager = live.runtime.session.sessionManager;
    const branch = manager.getBranch();
    const target = branch.findIndex((entry) => entry.id === targetId);
    if (target < 0) throw new Error(tr('ag.messageGone'));
    const records = branch
      .slice(target + 1)
      .filter((entry: any) => entry.type === 'custom' && entry.customType === UNDO_ENTRY_TYPE)
      .map((entry: any) => entry.data as Partial<UndoRecord>)
      .filter(
        (record): record is UndoRecord =>
          typeof record?.toolCallId === 'string' &&
          typeof record.path === 'string' &&
          !!record.before &&
          !!record.after,
      );
    // Check the whole chain before touching any file. A user's later edit must not
    // leave the other files half-rewound with a session leaf that still expects them.
    const restore = new Map<string, FileSnapshot>();
    const root = path.resolve(this.meta(live.id).cwd);
    for (const record of records.reverse()) {
      const current = path.resolve(record.path);
      const relative = path.relative(root, current);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
        throw new Error(`Cannot undo a file outside the session: ${record.path}`);
      if (!sameSnapshot(restore.get(current) ?? snapshotFile(current), record.after))
        throw new Error(`The file changed after this message, so it was not undone: ${record.path}`);
      if (!record.before.recoverable) throw new Error(`The file is too large to undo safely: ${current}`);
      restore.set(current, record.before);
    }
    for (const [file, before] of restore) restoreSnapshot(file, before);
  }

  async messageAction(id: string, entryId: string, action: 'rewind' | 'fork') {
    if (action !== 'rewind' && action !== 'fork') throw new Error('Unknown history action');
    const live = await this.ensure(id);
    const session = live.runtime.session;
    if (live.historyBusy || live.status === 'running' || !session.isIdle || live.tasks.size) {
      throw new Error(tr('ag.waitTask'));
    }
    const projected = session.sessionManager
      .buildSessionProjection()
      .entries.find((item) => item.sourceEntry.id === entryId);
    const entry = projected?.sourceEntry;
    const message = projected?.messages.find((item) => item.role === 'user');
    if (entry?.type !== 'message' || entry.message.role !== 'user' || !message) throw new Error(tr('ag.messageGone'));
    const draft = decodeUserContent(message.content);
    live.historyBusy = true;
    live.generation++;
    try {
      if (action === 'rewind') {
        // Restore files before moving the session leaf, while the branch still contains the undo records.
        this.undoFilesForRewind(live, entryId);
        const result = await session.navigateTree(entryId, { summarize: false });
        if (result.cancelled) throw new Error(tr('ag.rewindCancelled'));
        // Branch navigation alone only changes memory. A state-only entry makes
        // the new leaf survive reopening, even before another prompt is sent.
        session.sessionManager.appendCustomEntry('pi-desktop-rewind', { entryId });
        live.outputPaths.clear();
        this.restoreOutputPaths(live);
        this.cancelMetadata(live);
        const m = this.meta(id);
        if (m.autoUpdateMetadata !== false) delete m.description;
        m.updatedAt = Date.now();
        this.save();
        this.emitMeta(m);
        return { session: await this.open(id), draft };
      }
      const original = this.meta(id);
      const sourceFile = session.sessionFile;
      if (!sourceFile || !fs.existsSync(sourceFile)) throw new Error(tr('ag.waitSaved'));
      const manager = SessionManager.open(sourceFile, undefined, original.cwd);
      if (entry.parentId) manager.createBranchedSession(entry.parentId);
      else manager.newSession({ parentSession: sourceFile });
      const meta: SessionMeta = {
        ...original,
        id: crypto.randomUUID(),
        title: tr('ag.branchSuffix', { title: original.title }),
        description: undefined,
        autoName: false,
        titleLocked: true,
        autoNamed: false,
        nameAttempted: true,
        sessionFile: manager.getSessionFile() ?? null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastResponseAt: undefined,
      };
      manager.appendSessionInfo(meta.title);
      this.metas.unshift(meta);
      this.save();
      this.emitMeta(meta);
      return { session: await this.open(meta.id), draft };
    } finally {
      live.historyBusy = false;
    }
  }

  /**
   * A command the user typed with `!` in the composer. It runs through the shell the session's own `bash`
   * tool uses, so it starts where the model left that shell, and pi keeps the result in the conversation.
   */
  async bash(id: string, command: string, options: BashRunOptions = {}): Promise<BashRunResult> {
    if (!command.trim()) throw new Error(tr('ag.bashEmpty'));
    const live = await this.ensure(id);
    // The ghost text predicted the conversation so far; a command just changed it.
    this.abortSuggestion(id);
    // Rewinding or forking is moving the conversation: a message landing mid-switch would be lost.
    if (live.historyBusy) throw new Error(tr('ag.historyBusy'));
    const result = await live.runtime.session.executeBash(command, undefined, {
      excludeFromContext: options.excludeFromContext,
      id: options.id,
      // The session's own shell: `!` shares the folder and environment the model's commands left behind.
      operations: live.shell?.operations,
    });
    // Running a command is activity in this session: the sidebar order and the idle reset both read this.
    const m = this.meta(id);
    m.updatedAt = Date.now();
    this.save();
    this.emitMeta(m);
    return result;
  }

  async prompt(
    id: string,
    payload: unknown,
    behavior: StreamingBehavior,
    origin: 'user' | 'pr' = 'user',
    defaults?: WorkspaceDefaults,
  ): Promise<{ disposition: string }> {
    const live = await this.ensure(id);
    // The ghost text predicted the previous turn; a real message makes it stale.
    this.abortSuggestion(id);
    if (live.historyBusy) throw new Error(tr('ag.historyBusy'));
    const generation = live.generation;
    const normalized = await validatePromptPayload(payload);
    // Goal controls must execute immediately, not be expanded as a template or queued as conversation text.
    const goal = /^\/goal(?:\s+([\s\S]*))?$/.exec(normalized.text.trim());
    if (goal && normalized.attachments.length) throw new Error(tr('act.slashNoAttach'));
    const built = buildMessage(normalized);
    const { images } = built;
    const raw = goal ? `/goal ${goal[1] ?? ''}`.trimEnd() : built.message;
    const slash = raw.startsWith('/');
    const expanded = goal ? null : expandUserCommand(raw, live.runtime.session.promptTemplates);
    const message = expanded ? encodeUserCommandMessage(expanded.name, expanded.args, expanded.prompt) : raw;
    // Only the host's PR watcher may keep the automation bypass; a user/peer/task prompt that
    // arrives while that turn is starting must not inherit it, even if its text resembles an event.
    if (origin !== 'pr') {
      live.prAutomation = false;
      live.prTurnAllowed = undefined;
    }
    // Image checks yield; never submit an old, in-flight message to a session that has since ended.
    if (live.historyBusy) throw new Error(tr('ag.historyBusy'));
    if (live.disposed || live.generation !== generation)
      throw new Error(
        'The session closed while preparing this message. The draft has been retained; check history before retrying.',
      );
    if (built.message.trim() === '/reload') {
      await this.reload(id);
      return { disposition: 'handled' };
    }
    const session = live.runtime.session;
    if (images.length && !session.model?.input?.includes('image')) {
      throw new Error(
        'The selected model does not support image attachments. Choose an image-capable model or remove the images.',
      );
    }
    if (defaults) live.workspaceDefaults = defaults;
    const busy = session.isStreaming || live.status === 'running';
    // Do not queue stale watcher work behind a user turn that started during preflight.
    if (origin === 'pr' && (busy || !live.prTurnAllowed?.())) return { disposition: 'handled' };
    // A long gap means the prompt cache is gone: rebuild the context before this message instead of
    // re-sending the whole history at full price. Skipped while a turn runs and for injected messages.
    if (!busy && !slash && isPlainUserMessage(message)) await this.retireIdleContext(live, session);
    const m = this.meta(id);
    m.updatedAt = Date.now();
    this.save();
    this.emitMeta(m);
    this.kickPrWatch(id, 1_000);
    // follow_up queues while streaming, but does not start an idle agent.
    if (busy && behavior === 'followUp' && !goal) return { disposition: await session.followUp(message, images) };
    return new Promise((resolve, reject) => {
      let accepted = false;
      session
        .prompt(message, {
          images,
          streamingBehavior: busy && !slash ? behavior || 'steer' : undefined,
          source: 'rpc',
          preflightResult: (disposition) => {
            accepted = true;
            resolve({ disposition });
          },
        })
        .then(() => {
          if (!accepted) resolve({ disposition: 'handled' });
        })
        .catch((err: Error) => {
          if (!accepted) reject(err);
          else this.emit({ type: 'notify', sessionId: id, message: err.message, level: 'error' });
        });
    });
  }

  // ------------------------------------------------------------ session metadata

  private beginMetadataTurn(live: Live, m: SessionMeta, content: unknown) {
    if (m.autoUpdateMetadata === false) return;
    const task = naming.requestText(content);
    // The SDK may deliver a queued peer message before settling the current run.
    // Keep the session's own progress without summarizing the peer's request as its task.
    if (!task) return this.finishMetadataTurn(live, m);
    this.cancelMetadata(live);
    const titleSource = m.autoName && !m.titleLocked && !m.autoNamed && !m.nameAttempted ? task : undefined;
    live.metadataTurn = { task, startedAt: Date.now(), ...(titleSource ? { titleSource } : {}) };
    if (titleSource !== undefined) m.nameAttempted = true;
    if (!m.description) {
      // Show a bounded placeholder immediately, including when the model is offline.
      const title = titleSource === undefined ? null : naming.titleFromPrompt(task);
      m.nameAttempted = true;
      this.setMetadata(live, m, naming.titleFromPrompt(task, MAX_SESSION_DESCRIPTION - 1), title);
    }
  }

  private finishMetadataTurn(live: Live, m: SessionMeta, aborted = false) {
    const turn = live.metadataTurn;
    live.metadataTurn = undefined;
    if (!turn) return;
    if (aborted) this.cancelMetadata(live);
    else if (turn.progress && turn.progress !== turn.checkpoint)
      this.refreshMetadata(live, m, turn.task, turn.progress, turn.titleSource);
  }

  private cancelMetadata(live: Live) {
    live.metadataRun?.abort();
    live.metadataRun = undefined;
  }

  /** A one-off model call of the app's own, recorded under `origin`. */
  private complete(origin: RequestOrigin, ...args: Parameters<ModelRuntime['completeSimple']>) {
    return withOrigin({ origin }, () => this.models.completeSimple(...args));
  }

  private refreshMetadata(live: Live, m: SessionMeta, task: string, progress: string, titleSource: string | undefined) {
    const session = live.runtime.session;
    const model = session.model;
    if (m.autoUpdateMetadata === false || !model || model.provider === 'demo') return;
    this.cancelMetadata(live);
    const controller = new AbortController();
    live.metadataRun = controller;
    const timer = setTimeout(() => controller.abort(), naming.TIMEOUT_MS);
    // A title is named once from the first user message; later turns only refresh the description.
    const titlePending = titleSource !== undefined && m.autoName && !m.titleLocked && !m.autoNamed;
    const content = JSON.stringify({
      title: m.title,
      titleIsPlaceholder: titlePending,
      description: m.description,
      task,
      progress,
      ...(titlePending ? { firstPrompt: titleSource } : {}),
    });
    void this.complete(
      REQUEST_ORIGIN.naming,
      model,
      { systemPrompt: tr('ag.sessionDigestPrompt'), messages: [{ role: 'user', content, timestamp: Date.now() }] },
      { signal: controller.signal, maxTokens: 512, sessionId: m.id },
    )
      .then((reply) => {
        if (
          controller.signal.aborted ||
          live.disposed ||
          live.historyBusy ||
          session !== live.runtime.session ||
          m.archived ||
          m.autoUpdateMetadata === false
        )
          return;
        if (reply.stopReason === 'error' || reply.stopReason === 'aborted') return;
        const digest = naming.parseDigest(prediction.contentText(reply.content));
        if (!digest) return;
        // A manual rename while the model was thinking wins, but the description can still move forward.
        const title = titlePending && m.autoName && !m.titleLocked ? digest.title : null;
        if (title) m.autoNamed = true;
        this.setMetadata(live, m, digest.description, title);
      })
      .catch(() => {}) // Progress and interaction continue normally even if the side request fails.
      .finally(() => {
        clearTimeout(timer);
        if (live.metadataRun === controller) live.metadataRun = undefined;
      });
  }

  // ------------------------------------------------------------ work ideas

  /**
   * Ideas for the Work welcome screen, drawn from the titles of the recent Work sessions.
   * The answer is kept until those sessions change, so reopening the screen costs nothing.
   * Null when there is nothing to go on or no model answered: the screen shows its fixed ideas.
   */
  async workIdeas(): Promise<WorkIdea[] | null> {
    const settings = this.storedSettings();
    if (!settings.workIdeas) return null;
    const recent = this.metas
      .filter((m) => m.kind === 'work' && !m.archived && !m.autoName)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, workIdeas.RECENT_SESSIONS);
    if (!recent.length) return null;
    const key = recent.map((m) => `${m.id}:${m.title}`).join('\n');
    const cached = this.store.get<{ key: string; ideas: WorkIdea[] } | null>('workIdeas', null);
    if (cached?.key === key) return cached.ideas;
    const model = await this.workIdeasModel(settings, recent[0].model);
    if (!model || model.provider === 'demo') return null;
    const controller = new AbortController();
    this.namers.add(controller);
    const timer = setTimeout(() => controller.abort(), workIdeas.TIMEOUT_MS);
    try {
      const reply = await this.complete(
        REQUEST_ORIGIN.ideas,
        model,
        {
          systemPrompt: workIdeas.SYSTEM_PROMPT,
          messages: [
            { role: 'user', content: workIdeas.titlesText(recent.map((m) => m.title)), timestamp: Date.now() },
          ],
        },
        { signal: controller.signal, maxTokens: 1024 },
      );
      if (reply.stopReason === 'error' || reply.stopReason === 'aborted') return null;
      const ideas = workIdeas.parseIdeas(prediction.contentText(reply.content));
      if (ideas) this.store.set('workIdeas', { key, ideas });
      return ideas;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      this.namers.delete(controller);
    }
  }

  /** The model that writes the ideas, per the setting; a choice that cannot answer falls back to the cheap automatic one. */
  private async workIdeasModel(settings: Settings, current: string | null | undefined) {
    return this.modelFor(settings.workIdeasModel, settings.workIdeasModelId, current);
  }

  /** The model a side request uses, per a `session | auto | fixed` setting; a choice that cannot answer falls back to the cheap automatic one. */
  private modelFor(mode: WorkIdeasModelMode, fixedId: string | null, current: string | null | undefined) {
    const requested = mode === 'fixed' ? fixedId : mode === 'session' ? current : null;
    const model = this.findModel(requested);
    if (model && model.provider !== 'demo' && this.isAvailable(model)) return model;
    return this.autoSideModel(current);
  }

  // ------------------------------------------------------------ auto mode review

  /**
   * A model's verdict on a call that no rule settles. Null when review is off or the model failed or
   * timed out, which the kit treats as "ask the user"; the offline demo lets ordinary Code calls through
   * but keeps Work's destructive-shell fallback behind a prompt.
   */
  private async reviewCall(
    live: Live,
    call: { tool: string; input: unknown },
    cwd: string,
    signal?: AbortSignal,
  ): Promise<autoReview.ReviewDecision | null> {
    const settings = this.storedSettings();
    if (!settings.autoReview) return null;
    const session = live.runtime.session;
    const kind = this.meta(live.id).kind;
    const request = autoReview.latestRequest(session.messages);
    const args = JSON.stringify(call.input ?? {});
    const cacheKey = autoReview.reviewCacheKey({ tool: call.tool, args, cwd, kind, request });
    if (live.reviewedCalls.has(cacheKey)) return { risk: 'low', verdict: 'allow' };
    const current = session.model ? `${session.model.provider}/${session.model.id}` : this.meta(live.id).model;
    // The demo provider cannot review. Keep Work's destructive-shell fallback safe, while letting
    // ordinary Code calls exercise the same auto-review path without a network model.
    if (current?.startsWith('demo/')) {
      // Only ordinary shell commands go through unreviewed, as they always did offline; anything else
      // that reached the review still asks the user.
      if (!SHELL_TOOL_NAMES.has(call.tool)) return null;
      const command =
        typeof (call.input as { command?: unknown })?.command === 'string'
          ? String((call.input as { command?: string }).command)
          : '';
      return kind === 'work' && isRiskyCommand(command, kind) ? null : { risk: 'low', verdict: 'allow' };
    }
    // The model chosen in Settings → Models, or the session's own one when none was chosen or it is unavailable.
    const wanted = this.findModel(settings.autoReviewModel);
    const model = wanted && wanted.provider !== 'demo' && this.isAvailable(wanted) ? wanted : this.findModel(current);
    if (!model || model.provider === 'demo') return null;
    const controller = new AbortController();
    this.namers.add(controller);
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, clampTimeout(settings.autoReviewTimeout) * 1000);
    try {
      // No `reasoning` option: reasoning stays off where the model allows it, and where the catalog
      // cannot turn it off (off maps to null) the reply budget above covers the thinking too.
      const reply = await this.complete(
        REQUEST_ORIGIN.review,
        model,
        {
          systemPrompt: autoReview.REVIEW_POLICY,
          messages: [
            {
              role: 'user',
              timestamp: Date.now(),
              content: autoReview.reviewRequest({
                tool: call.tool,
                args: call.input,
                cwd,
                kind,
                request,
                history: autoReview.recentConversation(session.messages),
                steps: autoReview.recentSteps(session.messages),
              }),
            },
          ],
        },
        { signal: controller.signal, sessionId: live.id },
      );
      if (reply.stopReason === 'error' || reply.stopReason === 'aborted') return null;
      const decision = autoReview.parseDecision(prediction.contentText(reply.content));
      if (decision?.verdict === 'allow') live.reviewedCalls.add(cacheKey);
      return decision;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      this.namers.delete(controller);
    }
  }

  // ------------------------------------------------------------ next-message prediction

  private abortSuggestion(id: string) {
    this.suggesters.get(id)?.abort();
    this.suggesters.delete(id);
  }

  /** The live session only if it can answer right now (not closed, not mid-turn). */
  private idleLive(id: string) {
    const live = this.live.get(id);
    if (!live || live.disposed || live.historyBusy || live.status === 'running' || live.runtime.session.isStreaming)
      return null;
    return live;
  }

  /**
   * The cheapest real model already known to have credentials. The availability
   * snapshot is refreshed for the model pickers, so this does not re-run provider
   * auth checks on every turn. The offline demo model never predicts.
   */
  private autoSideModel(current: string | null | undefined) {
    const available = this.models.getAvailableSnapshot();
    const pick = pickSideModel(available, current);
    const fallback = available.length === 0 && current && !current.startsWith('demo/') ? current : null;
    return this.findModel(pick ?? fallback);
  }

  private isAvailable(model: { provider: string; id: string }) {
    const available = this.models.getAvailableSnapshot();
    // An empty snapshot means the availability check has not run yet: do not block
    // the configured model just because nobody has looked.
    return available.length === 0 || available.some((m) => m.provider === model.provider && m.id === model.id);
  }

  /** The prediction model: configured mode first, then the cheap automatic choice. */
  private sideModel(current: string | null | undefined, options?: SuggestionOptions) {
    const mode = options?.model;
    const requested = mode === 'session' ? current : mode === 'fixed' ? options?.modelId : null;
    if (requested) {
      const model = this.findModel(requested);
      // A fixed model also needs credentials; the session's own model is already running.
      if (model && model.provider !== 'demo' && (mode === 'session' || this.isAvailable(model))) return model;
    }
    return this.autoSideModel(current);
  }

  /**
   * Guess the user's next message with one cheap, tool-less request. It never
   * touches the session: no prompt, no tools, no context mutation. Every failure
   * is silent — the composer just keeps no ghost text.
   */
  async suggest(id: string, options?: SuggestionOptions): Promise<{ text: string } | null> {
    // Any prediction from before this call is stale, whether or not the turn can ask now.
    this.abortSuggestion(id);
    const live = this.idleLive(id);
    if (!live) return null;
    const session = live.runtime.session;
    const current = session.model ? `${session.model.provider}/${session.model.id}` : this.meta(id).model;
    const side = this.sideModel(current, options);
    // Fall back to the session model only on request failure. A blank or unusable guess is not a failure.
    const own = current ? this.findModel(current) : null;
    const candidates = [side, own && own.provider !== 'demo' && own !== side ? own : null].filter(
      (m): m is NonNullable<typeof side> => !!m,
    );
    if (!candidates.length) return null;
    const generation = live.generation;
    const context = options?.context ?? 'all';
    for (const model of candidates) {
      const excerpt = prediction.transcriptExcerpt(session.messages, {
        context,
        contextWindow: model.contextWindow,
      });
      if (!excerpt) return null;
      const controller = new AbortController();
      this.suggesters.set(id, controller);
      const timeout = context === 'all' ? prediction.FULL_TIMEOUT_MS : prediction.TIMEOUT_MS;
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const reply = await this.complete(
          REQUEST_ORIGIN.suggest,
          model,
          {
            systemPrompt: prediction.SYSTEM_PROMPT,
            messages: [{ role: 'user', content: excerpt.text, timestamp: Date.now() }],
          },
          { signal: controller.signal, maxTokens: 256, sessionId: id },
        );
        // A new turn, a replaced session or a closed one makes the reply stale.
        const now = this.live.get(id);
        if (!now || now !== live || now.disposed || now.generation !== generation) return null;
        if (now.status === 'running' || now.runtime.session.isStreaming) return null;
        if (controller.signal.aborted && this.suggesters.get(id) !== controller) return null; // superseded
        if (reply.stopReason === 'error' || reply.stopReason === 'aborted') continue;
        const text = prediction.cleanSuggestion(prediction.contentText(reply.content), excerpt.lastAssistant);
        return text ? { text } : null;
      } catch {
        if (controller.signal.aborted && this.suggesters.get(id) !== controller) return null;
        // fall through to the next candidate
      } finally {
        clearTimeout(timer);
        if (this.suggesters.get(id) === controller) this.suggesters.delete(id);
      }
      if (this.live.get(id) !== live || live.disposed) return null;
    }
    return null;
  }

  // ------------------------------------------------------------ side chat (/btw)

  private sideState(id: string, chatId: string): SideChat {
    const chat = this.sideChats.get(id)?.get(chatId);
    if (!chat) throw new Error('Side chat not found');
    return chat;
  }
  sideList(id: string) {
    return Array.from(this.sideChats.get(id)?.values() ?? [], ({ id, title }) => ({ id, title }));
  }
  sideCreate(id: string) {
    this.meta(id);
    const chats = this.sideChats.get(id) ?? new Map<string, SideChat>();
    const chat = { id: crypto.randomUUID(), title: '' };
    chats.set(chat.id, { ...chat, sessionId: id, turns: [], busy: false, quote: null });
    this.sideChats.set(id, chats);
    this.resourceChanged('sideChats');
    return chat;
  }
  private emitSide(chat: SideChat) {
    this.emit({ type: 'side', sessionId: chat.sessionId, chat: { ...chat, turns: chat.turns.slice() } });
  }
  sideGet(id: string, chatId: string): SideChat {
    const chat = this.sideState(id, chatId);
    return { ...chat, turns: chat.turns.slice() };
  }
  sideStage(id: string, chatId: string, quote: string | null) {
    const chat = this.sideState(id, chatId);
    chat.quote = quote?.trim().slice(0, 20_000) || null;
    this.emitSide(chat);
  }
  sideAbort(id: string, chatId: string) {
    this.sideRuns.get(this.sideState(id, chatId))?.abort();
  }
  sideReset(id: string, chatId: string) {
    this.sideAbort(id, chatId);
    const chat = { sessionId: id, id: chatId, title: '', turns: [], busy: false, quote: null };
    this.sideChats.get(id)!.set(chatId, chat);
    this.emitSide(chat);
    this.resourceChanged('sideChats');
  }

  /**
   * Ask the side chat of a session. The question joins the host-held thread and this
   * returns at once: the answer follows as another `side` event, so the sender is never
   * held open while the model thinks. The request carries a fresh transcript snapshot and
   * no tools; the session is never prompted, so this works mid-turn and leaves its context
   * alone. Failures land in the thread's `error`.
   */
  side(id: string, chatId: string, input: { text: string; quote?: string }): void {
    const chat = this.sideState(id, chatId);
    const text = String(input?.text ?? '').trim();
    const quote = (input?.quote ?? chat.quote)?.trim() || undefined;
    if (!text) throw new Error('Ask a question first');
    if (chat.busy) throw new Error('Wait for the answer first');
    chat.turns.push({ role: 'user', text, ...(quote ? { quote: quote.slice(0, 20_000) } : {}) });
    chat.quote = null;
    chat.busy = true;
    chat.error = undefined;
    const first = chat.turns.length === 1;
    if (first) chat.title = text.replace(/\s+/g, ' ').slice(0, MAX_SESSION_TITLE);
    this.emitSide(chat);
    if (first) this.resourceChanged('sideChats');
    const controller = new AbortController();
    this.sideRuns.set(chat, controller);
    void this.answerSide(id, chat, controller).catch((err) => console.warn('[side] answerSide threw:', err));
  }

  /** The request behind one side question, from the model call to the `side` event that ends it. */
  private async answerSide(id: string, chat: SideChat, controller: AbortController) {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, sideChat.SIDE_TIMEOUT_MS);
    try {
      const live = this.live.get(id);
      if (!live || live.disposed) throw new Error('Open the session before starting a side chat');
      const session = live.runtime.session;
      const current = session.model ? `${session.model.provider}/${session.model.id}` : this.meta(id).model;
      const model = (current ? this.findModel(current) : null) ?? this.autoSideModel(current);
      if (!model) throw new Error('No model is available for a side chat');
      const messages = sideChat.sideMessages(
        sideChat.sideTranscript(session.messages, { contextWindow: model.contextWindow }),
        chat.turns,
      );
      if (!messages) throw new Error('Ask a question first');
      const reply = await this.complete(
        REQUEST_ORIGIN.sideChat,
        model,
        { systemPrompt: sideChat.SIDE_SYSTEM_PROMPT, messages },
        { signal: controller.signal, maxTokens: 4096, sessionId: id },
      );
      if (this.sideChats.get(id)?.get(chat.id) !== chat) return; // reset or deleted while waiting
      if (controller.signal.aborted) throw new Error(timedOut ? 'The side chat timed out' : 'Cancelled');
      if (reply.stopReason === 'aborted') throw new Error(timedOut ? 'The side chat timed out' : 'Cancelled');
      if (reply.stopReason === 'error') throw new Error(reply.errorMessage || 'The model returned an error');
      const answer = prediction.contentText(reply.content).trim();
      if (!answer) throw new Error('The model returned no text');
      chat.turns.push({ role: 'assistant', text: answer });
    } catch (err) {
      if (this.sideChats.get(id)?.get(chat.id) === chat) chat.error = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
      this.sideRuns.delete(chat);
      if (this.sideChats.get(id)?.get(chat.id) === chat) {
        chat.busy = false;
        this.emitSide(chat);
      }
    }
  }

  private setMetadata(live: Live, m: SessionMeta, description: string, title: string | null) {
    const renamed = !!title && m.title !== title;
    if (!renamed && description === m.description) return;
    m.description = description;
    if (renamed) m.title = title;
    this.save();
    if (renamed) live.runtime.session.setSessionName(title);
    this.emitMeta(m);
  }

  // ------------------------------------------------------------ session settings

  private applyMode(id: string, mode: PermissionMode) {
    const m = this.meta(id);
    const live = this.live.get(id);
    if (live) live.kit.mode = mode;
    if (m.mode === mode) return;
    m.mode = mode;
    this.save();
    this.emitMeta(m);
  }
  setMode(id: string, mode: PermissionMode) {
    this.applyMode(id, mode);
  }
  setStyle(id: string, style: OutputStyle) {
    const m = this.meta(id);
    const live = this.live.get(id);
    if (live) live.kit.outputStyle = style;
    m.outputStyle = style;
    this.save();
    this.emitMeta(m);
  }

  update(id: string, patch: ApiArgs<'sessions:update'>[1], source: 'user' | 'agent' = 'user') {
    const m = this.meta(id);
    if (patch.pr !== undefined) m.pr = patch.pr;
    if (typeof patch.autoUpdateMetadata === 'boolean') {
      m.autoUpdateMetadata = patch.autoUpdateMetadata;
      const live = this.live.get(id);
      if (!patch.autoUpdateMetadata && live) {
        live.metadataTurn = undefined;
        this.cancelMetadata(live);
      }
    }
    if (patch.pinned !== undefined) m.pinned = patch.pinned || undefined;
    if (patch.personaId !== undefined) {
      // The card is read fresh each turn, so switching it applies to the next message, not this one.
      if (patch.personaId && !this.personas.get(patch.personaId)) throw new Error(tr('personas.missing'));
      m.personaId = patch.personaId || null;
    }
    if (patch.prAuto) {
      const a = patch.prAuto;
      if ((a.fixCi && !allowsPrRepair(this.prBar)) || (a.merge && (!this.prBar.enabled || !this.prBar.autoMerge)))
        throw new Error(tr('ag.prAutomationDisabled'));
      if (a.fixCi !== undefined && a.fixCi !== m.autoFixCi) {
        m.autoFixCi = a.fixCi;
        m.agentArmedCi = (a.fixCi && source === 'agent') || undefined;
      }
      if (source === 'user' && a.merge !== undefined) m.autoMerge = a.merge;
      if (a.fixDone || a.mergeDone) {
        m.prAutoDone = {
          ...m.prAutoDone,
          ...(a.fixDone ? { fix: a.fixDone } : {}),
          ...(a.mergeDone ? { merge: a.mergeDone } : {}),
        };
      }
    }
    if (patch.suggestion)
      m.suggestions = { ...m.suggestions, [patch.suggestion.key]: { state: patch.suggestion.state } };
    if (patch.prAuto || patch.pr !== undefined) this.kickPrWatch(id, 0);
    if (patch.title?.trim()) {
      // A title set by the user is final: stop the placeholder/auto-naming path.
      Object.assign(m, { title: patch.title.trim().slice(0, MAX_SESSION_TITLE), titleLocked: true, autoName: false });
      this.live.get(id)?.runtime.session.setSessionName(m.title);
    }
    this.save();
    this.emitMeta(m);
    return { ...m };
  }

  /**
   * The prompt section that teaches the knowledge tools. Only present while the
   * conversation has at least one base attached, so sessions without one keep a
   * lean prompt.
   */
  knowledgePrompt(m: SessionMeta): string | null {
    const ids = m.knowledgeBaseIds ?? [];
    if (ids.length === 0) return null;
    const bases = ids
      .map((id) => this.knowledge.get(id))
      .filter((base): base is NonNullable<typeof base> => Boolean(base));
    if (bases.length === 0) return null;
    const prompt = tr('ag.knowledgePrompt', { bases: bases.map((base) => base.name).join(', ') });
    if (m.kind === 'chat') return prompt;
    const writable = bases.filter((base) => base.agentAccess === 'write').map((base) => base.name);
    if (writable.length === 0) return prompt;
    return `${prompt}\n\n${tr('ag.knowledgeWritePrompt', { bases: writable.join(', ') })}`;
  }

  /** Attach knowledge bases to a conversation (or clear them with an empty list). */
  setKnowledge(id: string, ids: string[]): SessionMeta {
    const m = this.meta(id);
    const known = ids.filter((kb) => this.knowledge.get(kb) !== undefined);
    m.knowledgeBaseIds = known.length > 0 ? [...new Set(known)] : undefined;
    this.save();
    this.emitMeta(m);
    return { ...m };
  }

  /** Closes the agent but keeps everything on disk (worktree included), so unarchiving restores the session as it was. */
  async archive(id: string) {
    await this.dispose(id);
    const m = this.meta(id);
    m.archived = true;
    this.save();
    this.emitMeta(m);
  }
  unarchive(id: string) {
    const m = this.meta(id);
    m.archived = false;
    this.save();
    this.emitMeta(m);
    return { ...m };
  }

  /** The worktree Pi Desktop made for a session; one the user made themselves is never touched. */
  private ownsWorktree(m: SessionMeta) {
    return m.kind === 'code' && m.worktree && !m.external && m.cwd !== m.projectPath;
  }

  /** What deleting would lose, so the confirmation can say so. */
  async inspect(id: string): Promise<SessionCleanup> {
    const m = this.meta(id);
    if (!this.ownsWorktree(m)) return { worktree: null, branch: null, dirty: 0, unpushed: 0 };
    let dirty = 0,
      unpushed = 0;
    if (fs.existsSync(m.cwd)) {
      dirty = (await git.workState(m.cwd)).dirty.length;
      unpushed = await git.unpushedCommits(m.cwd, 'HEAD', m.baseCommit);
    }
    return { worktree: m.cwd, branch: m.branch, dirty, unpushed };
  }

  /** Delete the session from Pi Desktop: its record, its conversation file and the worktree it made. The project itself is untouched. */
  async remove(id: string): Promise<SessionRemoval> {
    const m = this.meta(id);
    await this.dispose(id);
    const result: SessionRemoval = { worktreeRemoved: false, branchKept: null };
    if (this.ownsWorktree(m)) {
      const root = await git.repoRoot(m.projectPath);
      if (root) {
        await git.removeWorktree(root, m.cwd);
        result.worktreeRemoved = true;
        // Commits that exist nowhere else outlive the session on their branch.
        const owned = m.ownedPrBranch ?? m.branch;
        if (owned && !(await git.deleteBranch(root, owned, m.baseCommit))) result.branchKept = owned;
      }
    }
    // A session imported from the pi CLI points at the user's own file.
    if (m.sessionFile && !m.imported) fs.rmSync(m.sessionFile, { force: true });
    // A chat's folder holds its session file and saved uploads; nothing else lives there.
    const chatsRoot = path.resolve(appChatsDir(this.opts.dataDir)) + path.sep;
    if (m.kind === 'chat' && path.resolve(m.cwd).startsWith(chatsRoot))
      fs.rmSync(m.cwd, { recursive: true, force: true });
    const sideChats = this.sideChats.get(id);
    for (const chat of sideChats?.values() ?? []) this.sideRuns.get(chat)?.abort();
    this.sideChats.delete(id);
    this.metas = this.metas.filter((x) => x.id !== id);
    for (const child of this.metas) if (child.parentId === id) delete child.parentId;
    this.save();
    return result;
  }

  /** Explicit agent handoff: open the preview before even resolving/fetching the Git base. */
  private async launchChild(fromId: string, task: SpawnTask, defaults?: WorkspaceDefaults) {
    const launch = { type: 'session_launch', sessionId: fromId, launchId: crypto.randomUUID() } as const;
    this.emit({
      ...launch,
      phase: 'starting',
      kind: task.codeFolder ? 'code' : this.meta(fromId).kind,
      prompt: task.prompt,
    });
    try {
      const meta = await this.spawn(fromId, task, undefined, defaults);
      this.emit({ ...launch, phase: 'created', meta });
      return meta;
    } catch (err) {
      this.emit({ ...launch, phase: 'failed', error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  }

  /** Both handoff paths create one child and dispatch its first prompt here, never in the view. */
  async spawn(fromId: string, task: SpawnTask, key?: string, defaults?: WorkspaceDefaults): Promise<SessionMeta> {
    const from = this.meta(fromId);
    const prompt = task.prompt.trim();
    if (!prompt) throw new Error('The task has no instructions');
    // Coding work found in a Work task runs as a Code session in one of the project's linked Code folders.
    const codeFolder = task.codeFolder;
    if (
      codeFolder &&
      !(
        from.kind === 'work' &&
        this.projects
          .workFolders()
          .find((p) => p.path === from.projectPath)
          ?.codeFolders?.includes(codeFolder)
      )
    ) {
      throw new Error(`${codeFolder} is not a Code folder of this project`);
    }
    const kind = codeFolder ? 'code' : from.kind;
    const projectPath = codeFolder ?? (kind === 'work' ? from.cwd : from.projectPath);
    if ((kind === 'work' && (task.worktree !== undefined || task.baseRef)) || (task.worktree === false && task.baseRef))
      throw new Error(tr('ag.taskWorkspaceConflict'));
    if (task.baseRef?.startsWith('-')) throw new Error(tr('ag.invalidBaseRef'));
    const meta = await this.create({
      kind,
      projectPath,
      ...(kind === 'code' && sessionWorkspace(projectPath, defaults, task)),
      title: task.title.trim().slice(0, 80) || 'New session',
      model: from.model,
      thinking: from.thinking,
      outputStyle: from.outputStyle,
      parentId: from.id,
      // A suggestion the user accepts must not silently inherit "bypass".
      mode: from.mode === 'bypass' ? 'auto' : from.mode,
    });
    if (key) {
      from.suggestions = { ...from.suggestions, [key]: { state: 'started', sessionId: meta.id } };
      this.save();
      this.emitMeta(from);
    }
    void this.prompt(
      meta.id,
      { text: encodeTaskMessage(task.title, prompt), attachments: [], clientId: crypto.randomUUID() },
      'steer',
    ).catch((err: Error) => this.emit({ type: 'notify', sessionId: meta.id, message: err.message, level: 'error' }));
    return { ...meta };
  }

  // ------------------------------------------------------------ talking to other sessions

  private peer(fromId: string, toId: string) {
    const from = this.meta(fromId);
    const to = this.metas.find((x) => x.id === toId);
    if (!to || to.id === from.id) throw new Error(`No other session ${toId}. Use pidesk_list_sessions to see the ids.`);
    if (to.kind !== from.kind || to.projectPath !== from.projectPath)
      throw new Error('That session belongs to a different project.');
    if (to.archived) throw new Error('That session is archived.');
    return { from, to };
  }

  /**
   * Other open sessions, most recently active first: this session's project, or every Work and Code session
   * with `scope` "all". A query matches metadata first, then the latest messages.
   */
  peerList(fromId: string, scope: SessionScope = 'project', query = '') {
    const from = this.meta(fromId);
    const q = query.trim().toLowerCase();
    const pool = this.metas
      .filter(
        (m) =>
          m.id !== from.id &&
          !m.archived &&
          (scope === 'all' || (m.kind === from.kind && m.projectPath === from.projectPath)),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    // Titles and folders are cheap to match; only the most recent sessions have their files read.
    const said = (m: SessionMeta, i: number) =>
      i < PEER_SEARCH_FILES &&
      !!m.sessionFile &&
      fs.existsSync(m.sessionFile) &&
      readTranscript(m.sessionFile, PEER_SEARCH_MESSAGES).some((l) => l.text.toLowerCase().includes(q));
    return (
      q
        ? pool.filter(
            (m, i) =>
              m.title.toLowerCase().includes(q) ||
              m.description?.toLowerCase().includes(q) ||
              m.projectPath.toLowerCase().includes(q) ||
              said(m, i),
          )
        : pool
    )
      .slice(0, PEER_LIST_MAX)
      .map((m) => ({
        id: m.id,
        kind: m.kind,
        project: m.projectPath,
        title: m.title,
        description: m.description,
        status: this.live.get(m.id)?.status ?? ('idle' as const),
        branch: m.branch,
        updatedAt: m.updatedAt,
      }));
  }

  /** The last few user and assistant messages of another session, of any project; reading changes nothing there. */
  peerRead(fromId: string, toId: string, limit = 10) {
    const to = this.metas.find((x) => x.id === toId);
    if (!to || to.id === fromId) throw new Error(`No other session ${toId}. Use pidesk_list_sessions to see the ids.`);
    return to.sessionFile && fs.existsSync(to.sessionFile)
      ? readTranscript(to.sessionFile, Math.max(1, Math.min(limit, PEER_READ_MAX)))
      : [];
  }

  private peerSent = new Map<string, number[]>();
  /** Deliver a message to another session: it starts a turn there, or waits until the one in progress ends. */
  async peerSend(fromId: string, toId: string, text: string): Promise<'delivered' | 'queued'> {
    const { from, to } = this.peer(fromId, toId);
    const body = peerMessageBody(text);
    if (!body) throw new Error('The message is empty');
    // Two sessions answering each other would never stop: cap what one session may send to another.
    const key = `${from.id}>${to.id}`;
    const recent = (this.peerSent.get(key) ?? []).filter((t) => Date.now() - t < 10 * 60_000);
    if (recent.length >= 8)
      throw new Error('Too many messages to that session in a short time. Wait for it, or tell the user.');
    this.peerSent.set(key, [...recent, Date.now()]);
    const { disposition } = await this.prompt(
      to.id,
      {
        text: encodePeerMessage({ id: from.id, title: from.title }, body),
        attachments: [],
        clientId: crypto.randomUUID(),
      },
      'followUp',
    );
    return disposition === 'queued' ? 'queued' : 'delivered';
  }

  private async dispose(id: string) {
    const watch = this.prWatches.get(id);
    this.stopPrWatch(id);
    // A gh process running with the worktree as its cwd blocks deleting that worktree.
    await watch?.read;
    if (this.idlePrRead?.id === id) await this.idlePrRead.read;
    const live = this.live.get(id);
    if (!live) return;
    this.abortSuggestion(id);
    this.cancelMetadata(live);
    live.disposed = true;
    live.generation++;
    this.live.delete(id);
    this.cancelPending(live);
    // Background subagents and shells die with their session.
    this.stopTasks(live);
    live.unsubscribe?.();
    this.setStatus(live, 'idle');
    await live.reloadTask?.catch(() => {});
    await live.runtime.dispose().catch(() => {});
  }

  /** Nothing a session started may wake it later: used when the user stops the turn and on close. */
  private stopTasks(live: Live) {
    for (const stop of live.tasks.values()) stop.abort();
  }

  async abort(id: string) {
    const live = this.live.get(id);
    if (!live) return;
    this.cancelPending(live);
    // Stopping the turn stops its background tasks too; their notifications would start a new turn.
    this.stopTasks(live);
    // A `!command` of the user's is a bash execution of its own: Stop interrupts it with the turn.
    live.runtime.session.abortBash();
    await live.runtime.session.abort();
  }
  clearQueue(id: string) {
    const live = this.live.get(id);
    if (!live) return { steering: [], followUp: [] };
    const q = live.runtime.session.clearQueue();
    return { steering: [...q.steering], followUp: [...q.followUp] };
  }
  /** Refresh resources in place: the conversation, model and desktop session stay intact. */
  async reload(id: string) {
    const live = await this.ensure(id);
    const session = live.runtime.session;
    if (
      live.historyBusy ||
      live.status === 'running' ||
      !session.isIdle ||
      session.isRetrying ||
      session.isBashRunning ||
      live.tasks.size ||
      live.pending.size
    ) {
      throw new Error(tr('ag.reloadBusy'));
    }
    live.historyBusy = true;
    this.abortSuggestion(id);
    try {
      live.reloadTask = session.reload();
      await live.reloadTask;
      if (live.disposed) return;
      this.resourceChanged('sessionResources');
      this.emit({ type: 'notify', sessionId: id, message: tr('ag.reloaded'), level: 'info' });
    } finally {
      live.reloadTask = undefined;
      live.historyBusy = false;
    }
  }

  async newContext(id: string) {
    const live = await this.ensure(id);
    if (live.historyBusy) throw new Error(tr('ag.historyBusy'));
    this.abortSuggestion(id);
    await live.runtime.newSession();
  }

  /**
   * A session idle past its prompt-cache lifetime starts over before this message: the old messages
   * leave the model's context and one handoff card stays behind. The card is read out of the session
   * file and the entries are dropped with `context_edit`, so nothing is summarized and nothing is
   * re-sent — the alternative was paying full price for the whole history.
   */
  private async retireIdleContext(live: Live, session: AgentSession) {
    const model = session.model;
    if (!model) return;
    const m = this.meta(live.id);
    const threshold = idleResetMinutes(
      this.storedSettings(),
      modelKey(model.provider, model.id),
      declaredCacheMinutes(model),
    );
    const idleMinutes = (Date.now() - m.updatedAt) / MINUTE_MS;
    if (threshold <= 0 || idleMinutes < threshold) return;
    const measured = session.getContextUsage()?.tokens;
    const tokens = measured ?? session.messages.reduce((n, message) => n + estimateTokens(message), 0);
    if (tokens < IDLE_RESET_MIN_TOKENS) return;
    const manager = session.sessionManager;
    const card = buildHandoff(manager, { sessionId: m.id, title: m.title, idleMinutes, tokens });
    try {
      await session.sendCustomMessage(
        { customType: HANDOFF_CUSTOM_TYPE, content: card.text, display: true, details: card.details },
        { triggerTurn: false },
      );
      // Everything above the card leaves the context; the card is a custom message, so it stays.
      dropContextAbove(manager);
      session.refreshContext();
    } catch (err) {
      // A rebuild that fails leaves the conversation intact; the message is still sent as usual.
      console.warn('[idle-reset] rebuilding the context failed:', err);
    }
  }
  async compact(id: string, instructions?: string) {
    const live = await this.ensure(id);
    if (live.historyBusy) throw new Error(tr('ag.historyBusy'));
    const r = await live.runtime.session.compact(instructions);
    return { tokensBefore: r.tokensBefore, estimatedTokensAfter: r.estimatedTokensAfter };
  }
  /** Messages the latest compaction left out of the context, for showing them again on demand. */
  async compactedHistory(id: string): Promise<AgentMessage[]> {
    const live = await this.ensure(id);
    const { session } = live.runtime;
    return withScriptTools(session.sessionManager, this.compactedMessages(session));
  }

  /** Messages an idle rebuild left out of the context: the ones behind the newest handoff card. */
  async handoffHistory(id: string): Promise<AgentMessage[]> {
    const live = await this.ensure(id);
    const { session } = live.runtime;
    return withScriptTools(session.sessionManager, this.omittedMessages(session));
  }

  private omittedMessages(session: AgentSession): AgentMessage[] {
    return omittedMessages(session.sessionManager);
  }
  private statsOf(session: AgentSession): SessionStats | null {
    try {
      const s = session.getSessionStats();
      const usage = s.contextUsage as SessionStats['contextUsage'];
      const contextWindow = usage?.contextWindow || session.model?.contextWindow || 0;
      // pi reports no usage right after a compaction (the last response predates it); estimate it so the ring is not stale.
      const contextUsage =
        usage?.percent == null && contextWindow > 0 ? this.estimatedContextUsage(session, contextWindow) : usage;
      return {
        userMessages: s.userMessages,
        assistantMessages: s.assistantMessages,
        toolCalls: s.toolCalls,
        tokens: s.tokens,
        cost: s.cost,
        contextUsage,
      };
    } catch {
      return null;
    }
  }
  async stats(id: string) {
    const live = this.live.get(id);
    return live ? this.statsOf(live.runtime.session) : null;
  }

  /** Where the context window goes. Fixed parts are estimated from their text; messages fill the rest of the last measured total. */
  context(id: string): ContextBreakdown | null {
    const live = this.live.get(id);
    if (!live) return null;
    const session = live.runtime.session;
    const usage = session.getContextUsage();
    const contextWindow = usage?.contextWindow || session.model?.contextWindow || 0;
    if (!contextWindow) return null;
    const { items, sum, prompt, fixed } = this.contextFixed(session);
    const measured = usage?.tokens ?? null;
    const used =
      measured != null
        ? Math.max(measured, fixed)
        : fixed + session.messages.reduce((n, m) => n + estimateTokens(m), 0);
    const stats = session.getSessionStats();
    const compaction = session.settingsManager.getCompactionSettings(session.model ?? undefined);
    const buffer = compaction.enabled ? Math.min(compaction.reserveTokens, Math.max(0, contextWindow - used)) : 0;
    return {
      contextWindow,
      used,
      estimated: measured == null,
      cache: { input: stats.tokens.input, cacheRead: stats.tokens.cacheRead, cacheWrite: stats.tokens.cacheWrite },
      cost: stats.cost,
      categories: [
        { key: 'messages', label: 'Messages', tokens: used - fixed },
        { key: 'mcp', label: 'MCP tools', tokens: sum('mcp') },
        { key: 'extension', label: 'Extension tools', tokens: sum('extension') },
        { key: 'system', label: 'System tools', tokens: sum('system') },
        { key: 'skills', label: 'Skills', tokens: sum('skills') },
        { key: 'memory', label: 'Memory files', tokens: sum('memory') },
        { key: 'prompt', label: 'System prompt', tokens: prompt },
        { key: 'buffer', label: 'Autocompact buffer', tokens: buffer },
        { key: 'free', label: 'Free space', tokens: Math.max(0, contextWindow - used - buffer) },
      ],
      items: items.sort((a, b) => b.tokens - a.tokens),
    };
  }

  /** The fixed part of the context window: the system prompt, the tools, skills and memory files in it. */
  private contextFixed(session: AgentSession) {
    const items: ContextBreakdown['items'] = [];
    const active = new Set(session.getActiveToolNames());
    for (const tool of session.getAllTools()) {
      if (!active.has(tool.name)) continue;
      const where = tool.sourceInfo?.path ?? '';
      const group = /\bmcp\b/i.test(`${where} ${tool.sourceInfo?.source ?? ''}`)
        ? 'mcp'
        : where.startsWith('builtin:')
          ? 'system'
          : 'extension';
      const text =
        tool.name +
        (tool.description ?? '') +
        JSON.stringify(tool.parameters ?? {}) +
        (tool.promptGuidelines ?? []).join('\n');
      items.push({ group, name: tool.name, tokens: approxTokens(text) });
    }
    const loader = session.resourceLoader;
    for (const skill of loader.getSkills().skills) {
      if (!skill.disableModelInvocation)
        items.push({ group: 'skills', name: skill.name, tokens: approxTokens(formatSkillsForPrompt([skill])) });
    }
    for (const file of loader.getAgentsFiles().agentsFiles)
      items.push({ group: 'memory', name: file.path, tokens: approxTokens(file.content) });
    const sum = (group: string) => items.filter((i) => i.group === group).reduce((n, i) => n + i.tokens, 0);
    // Skills and memory files are part of the system prompt text; count them once.
    const prompt = Math.max(0, approxTokens(session.systemPrompt) - sum('skills') - sum('memory'));
    const fixed = prompt + sum('mcp') + sum('extension') + sum('system') + sum('skills') + sum('memory');
    return { items, sum, prompt, fixed };
  }

  /** Post-compaction usage, estimated from the projected messages until the next response measures it. */
  private estimatedContextUsage(
    session: AgentSession,
    contextWindow: number,
  ): NonNullable<SessionStats['contextUsage']> {
    const { fixed } = this.contextFixed(session);
    const tokens = fixed + session.messages.reduce((n, m) => n + estimateTokens(m), 0);
    return { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
  }

  async exportHtml(id: string) {
    const live = await this.ensure(id);
    return { path: await live.runtime.session.exportToHtml() };
  }
  async clone(id: string) {
    const live = await this.ensure(id);
    this.abortSuggestion(id);
    const leafId = live.runtime.session.sessionManager.getLeafId();
    if (!leafId) throw new Error('Cannot fork an empty session');
    await live.runtime.fork(leafId, { position: 'at' });
  }
  async setModel(id: string, modelId: string) {
    const live = await this.ensure(id);
    const model = this.findModel(modelId);
    if (!model) throw new Error(`Model not found: ${modelId}`);
    const session = live.runtime.session;
    await session.setModel(model);
    const m = this.meta(id);
    m.model = modelId;
    m.thinking = session.thinkingLevel as ThinkingLevel;
    if (m.fastModel && (m.fastModel !== modelId || !supportsFast(model, this.admin.fastCapability(modelId))))
      delete m.fastModel;
    this.save();
    this.emitMeta(m);
    return {
      levels: session.getAvailableThinkingLevels() as ThinkingLevel[],
      thinking: session.thinkingLevel as ThinkingLevel,
    };
  }
  async setThinking(id: string, level: ThinkingLevel) {
    const live = await this.ensure(id);
    live.runtime.session.setThinkingLevel(level);
    const m = this.meta(id);
    m.thinking = live.runtime.session.thinkingLevel as ThinkingLevel;
    this.save();
  }
  async setFast(id: string, selected: string, enabled: boolean) {
    const { runtime } = await this.ensure(id);
    const model = runtime.session.model;
    if (
      enabled &&
      (!model ||
        modelKey(model.provider, model.id) !== selected ||
        !supportsFast(model, this.admin.fastCapability(selected)))
    ) {
      throw new Error(tr('composer.fastUnavailable'));
    }
    const m = this.meta(id);
    if (enabled) m.fastModel = selected;
    else if (m.fastModel === selected) delete m.fastModel;
    this.save();
    this.emitMeta(m);
  }
  async commands(id: string): Promise<SlashCommand[]> {
    const live = await this.ensure(id);
    const session = live.runtime.session;
    const out: SlashCommand[] = [];
    for (const c of session.extensionRunner.getRegisteredCommands())
      out.push({ name: c.invocationName, description: c.description, source: 'extension' });
    for (const t of session.promptTemplates) out.push({ name: t.name, description: t.description, source: 'prompt' });
    for (const s of session.resourceLoader.getSkills().skills)
      out.push({ name: `skill:${s.name}`, description: s.description, source: 'skill' });
    return out;
  }
  // ------------------------------------------------------------ files / git

  async changes(id: string): Promise<ChangeSet> {
    const m = this.meta(id);
    await this.syncBranch(m);
    void this.fetchRemotes(m);
    // Session-base diff for the Diff panel, plus live working-tree state for the branch bar.
    const base = await git.diffBase(m.cwd, m.baseCommit, m.baseBranch);
    const prBase = m.prBinding
      ? `${m.prBinding.baseRemote}/${this.prBases.get(id) ?? m.prBinding.baseBranch}`
      : this.prBases.get(id);
    const [files, state, root] = await Promise.all([
      git.changes(m.cwd, base),
      git.workState(m.cwd, prBase ?? m.baseBranch),
      git.repoRoot(m.cwd),
    ]);
    return { repo: !!root, files, state };
  }
  async diff(id: string, base: DiffBase): Promise<DiffComparison> {
    const m = this.meta(id);
    if (base.kind !== 'lastTurn') return git.compare(m.cwd, m.baseCommit, base);
    const live = await this.ensure(id);
    const records = new Map<string, UndoRecord>();
    for (const entry of live.runtime.session.sessionManager.getBranch()) {
      if (entry.type === 'message' && entry.message.role === 'user') records.clear();
      if (entry.type !== 'custom' || entry.customType !== UNDO_ENTRY_TYPE) continue;
      const record = entry.data as UndoRecord;
      const first = records.get(record.path);
      records.set(record.path, { ...record, before: first?.before ?? record.before });
    }
    const files: SnapshotChange[] = [];
    for (const record of records.values()) {
      const { before, after } = record;
      if (before.recoverable && after.recoverable && before.exists === after.exists && before.data === after.data)
        continue;
      const relative = path.relative(m.cwd, record.path);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
      const { before: oldText, after: newText, binary } = snapshotContent(record);
      files.push({
        path: relative.replace(/\\/g, '/'),
        status: !before.exists ? 'A' : !after.exists ? 'D' : 'M',
        binary,
        ...diffStats(oldText, newText),
        rev: record.toolCallId,
        before: oldText,
        after: newText,
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { base: null, files, commits: [] };
  }
  /** Measure the session's changes from another branch: the diff, commit list and file contents all follow `baseBranch`. */
  async setBase(id: string, ref: string) {
    const m = this.meta(id);
    if (m.kind !== 'code' || !(await git.resolveRef(m.cwd, ref))) throw new Error(`Unknown branch ${ref}`);
    const fork = await git.mergeBase(m.cwd, ref);
    m.baseBranch = ref;
    // The recorded commit is what the diff falls back to while the session sits on the base branch itself.
    if (fork) m.baseCommit = fork;
    this.save();
    this.emitMeta(m);
  }
  async commits(id: string) {
    const m = this.meta(id);
    return git.commits(m.cwd, await git.diffBase(m.cwd, m.baseCommit, m.baseBranch));
  }
  commitChanges(id: string, hash: string) {
    return git.commitChanges(this.meta(id).cwd, hash);
  }
  async changeContent(id: string, file: string, hash: string | null, base?: string | null) {
    const m = this.meta(id);
    const from = hash ? null : base !== undefined ? base : await git.diffBase(m.cwd, m.baseCommit, m.baseBranch);
    return git.changeContent(m.cwd, from, file, hash);
  }
  async prStatus(id: string) {
    const m = this.meta(id);
    if (!this.prBar.enabled) return null;
    const epoch = this.prWatchEpoch;
    await this.syncBranch(m);
    if (epoch !== this.prWatchEpoch) return null;
    const pr = await git.prStatus(m.cwd, m.prBinding);
    if (epoch !== this.prWatchEpoch) return null;
    // Publish null as well so a branch switch or a closed/deleted PR cannot leave stale metadata
    // in the renderer. A subsequent refresh can then discover a PR on the new current branch.
    this.publishPr(m, pr);
    return pr;
  }
  prThreads(id: string) {
    const m = this.meta(id);
    return git.prThreads(m.cwd, m.prBinding);
  }
  prReply(id: string, threadId: string, body: string) {
    const m = this.meta(id);
    return git.replyToThread(m.cwd, threadId, body, m.prBinding);
  }
  prResolve(id: string, threadId: string, resolved: boolean) {
    const m = this.meta(id);
    return git.setThreadResolved(m.cwd, threadId, resolved, m.prBinding);
  }
  existing(id: string, paths: string[]) {
    const cwd = this.meta(id).cwd;
    return paths.filter((p) => {
      try {
        return fs.statSync(path.resolve(cwd, p)).isFile();
      } catch {
        return false;
      }
    });
  }
  files(id: string) {
    return git.listFiles(this.meta(id).cwd);
  }
  async readFile(id: string, rel: string) {
    const cwd = this.meta(id).cwd;
    const allowed = this.live.get(id)?.outputPaths ?? [];
    return readSessionFile(cwd, await locateSessionFile(cwd, rel, () => git.listFiles(cwd)), [...allowed]);
  }
  workspaceFile(id: string, file: string) {
    return readWorkspaceFile(this.meta(id).cwd, file);
  }
  async search(id: string, query: string, caseSensitive: boolean) {
    const cwd = this.meta(id).cwd;
    return searchSessionFiles(cwd, await git.listFiles(cwd), query, caseSensitive);
  }
  async readMedia(id: string, rel: string) {
    const cwd = this.meta(id).cwd;
    const allowed = this.live.get(id)?.outputPaths ?? [];
    return readSessionMedia(cwd, await locateSessionFile(cwd, rel, () => git.listFiles(cwd)), [...allowed]);
  }
  async readImage(id: string, rel: string) {
    const cwd = this.meta(id).cwd;
    const allowed = this.live.get(id)?.outputPaths ?? [];
    return readSessionImage(cwd, await locateSessionFile(cwd, rel, () => git.listFiles(cwd)), [...allowed]);
  }
  /** Absolute path of a session file, or an exact file this session operated on, for main to open or reveal. */
  resolvePath(id: string, rel: string) {
    const live = this.live.get(id);
    return resolveSessionPath(this.meta(id).cwd, rel, live ? [...live.outputPaths] : []);
  }

  // ------------------------------------------------------------ PR watch

  /** Re-read the host's settings after main saved them; display-only changes leave the watcher alone. */
  refreshPrBarSettings() {
    const next = normalizePrBar(this.storedSettings().prBar);
    const { placement: _previousPlacement, ...previousWatch } = this.prBar;
    const { placement: _placement, ...nextWatch } = next;
    this.prBar = next;
    if (JSON.stringify(previousWatch) === JSON.stringify(nextWatch)) return;
    this.prWatchEpoch++;
    for (const entry of this.prWatches.values()) {
      clearTimeout(entry.timer);
      entry.again = false;
      if (!next.enabled) entry.watcher.reset();
    }
    for (const live of this.live.values()) {
      if (live.prTurnAllowed && !live.prTurnAllowed()) {
        live.prAutomation = false;
        if (live.runtime.session.isStreaming) void this.abort(live.id).catch(() => {});
      }
      if (next.enabled) this.startPrWatch(live.id);
    }
    this.scheduleIdlePrs(next.enabled && !previousWatch.enabled ? IDLE_FIRST_MS : next.idleSeconds * 1000);
  }

  private startPrWatch(id: string) {
    const m = this.meta(id);
    if (m.kind !== 'code' || m.archived || !m.branch || !this.live.has(id)) return;
    if (!this.prWatches.has(id)) this.prWatches.set(id, { watcher: new PrWatcher() });
    this.kickPrWatch(id, 0);
  }

  private stopPrWatch(id: string) {
    const entry = this.prWatches.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.prWatches.delete(id);
  }

  /** Look sooner than the schedule says, e.g. right after a turn that may have pushed. */
  private kickPrWatch(id: string, delay = 0) {
    if (!this.prBar.enabled || this.shuttingDown) return;
    const entry = this.prWatches.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.prTick(id), delay);
    entry.timer.unref?.();
  }

  private async prTick(id: string) {
    if (!this.prBar.enabled || this.shuttingDown) return;
    const entry = this.prWatches.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    // Two overlapping looks could deliver the same event twice: the running one looks again instead.
    if (entry.busy) {
      entry.again = true;
      return;
    }
    entry.busy = true;
    try {
      await this.prLook(id, entry);
    } finally {
      entry.busy = false;
      if (entry.again && this.prWatches.get(id) === entry && this.prBar.enabled && !this.shuttingDown) {
        entry.again = false;
        entry.timer = setTimeout(() => void this.prTick(id), 500);
        entry.timer.unref?.();
      }
    }
  }

  private async prLook(id: string, entry: PrWatchEntry) {
    const m = this.meta(id);
    const epoch = this.prWatchEpoch;
    await this.syncBranch(m);
    if (epoch !== this.prWatchEpoch || this.prWatches.get(id) !== entry || this.shuttingDown) return;
    if (m.kind !== 'code' || m.archived || !m.branch || !this.live.has(id)) return this.stopPrWatch(id);
    entry.read = git.readPr(m.cwd, m.prBinding).catch(() => null);
    const snapshot = (await entry.read) as Awaited<ReturnType<typeof git.readPr>>;
    entry.read = undefined;
    // A look can outlive its session, or be overtaken by a newer one: drop the result then.
    if (epoch !== this.prWatchEpoch || this.prWatches.get(id) !== entry || this.shuttingDown) return;
    // A different PR (the branch got a new one) has its own comment history: baseline it again.
    if (snapshot && snapshot.status.num !== entry.num) {
      entry.num = snapshot.status.num;
      entry.watcher.reset();
    }
    const result = entry.watcher.observe(snapshot, {
      autoFixCi: m.autoFixCi,
      autoMerge: m.autoMerge,
      done: m.prAutoDone,
      settings: this.prBar,
    });
    this.publishPr(m, result.status);
    if (result.pending) void this.deliverPrEvent(id, entry, result.pending);
    if (result.done) return;
    entry.timer = setTimeout(() => void this.prTick(id), result.after);
    entry.timer.unref?.();
  }

  private scheduleIdlePrs(delay: number) {
    clearTimeout(this.idlePrTimer);
    if (!this.prBar.enabled || !this.prBar.watchInactive || this.shuttingDown || this.idlePrBusy) return;
    this.idlePrTimer = setTimeout(() => void this.lookIdlePrs(), delay);
    this.idlePrTimer.unref?.();
  }

  /**
   * A PR moves on while its session sits closed (merged, conflicting, new comments): read each open one
   * in turn, so the sidebar and the inbox are not left with what was true when it was last opened.
   * Live sessions are left to their own watch.
   */
  private async lookIdlePrs() {
    if (!this.prBar.enabled || !this.prBar.watchInactive || this.shuttingDown || this.idlePrBusy) return;
    this.idlePrBusy = true;
    const epoch = this.prWatchEpoch;
    const idle = this.metas.filter(
      (m) => m.kind === 'code' && !m.archived && m.branch && m.pr?.state === 'open' && !this.prWatches.has(m.id),
    );
    try {
      for (const { id } of idle) {
        const m = this.metas.find((x) => x.id === id);
        if (!m || m.archived || this.prWatches.has(id) || !fs.existsSync(m.cwd)) continue;
        await this.syncBranch(m);
        if (epoch !== this.prWatchEpoch || this.shuttingDown) return;
        if (m.archived || this.prWatches.has(id) || !this.metas.includes(m)) continue;
        const read = git.readPr(m.cwd, m.prBinding).catch(() => null);
        this.idlePrRead = { id, read };
        const snapshot = await read;
        this.idlePrRead = undefined;
        if (epoch !== this.prWatchEpoch || this.shuttingDown) return;
        // Opened, archived or removed meanwhile: its own watch, or nobody, has the say now.
        if (snapshot && this.metas.includes(m) && !m.archived && !this.prWatches.has(id))
          this.publishPr(m, snapshot.status);
      }
    } catch {
      // One unreadable repository must not end the looks for the rest.
    } finally {
      this.idlePrRead = undefined;
      this.idlePrBusy = false;
      this.scheduleIdlePrs(this.prBar.idleSeconds * 1000);
    }
  }

  /** Keep the session's PR summary and the bar in step; the summary also survives a restart. */
  private publishPr(m: SessionMeta, status: PrStatus | null) {
    const summary = status ? { num: status.num, url: status.url, state: status.state, draft: status.draft } : null;
    if (summary && JSON.stringify(summary) !== JSON.stringify(m.pr)) {
      m.pr = summary;
      this.save();
    }
    // Only a live PR has a target worth following; a merged or closed one no longer asks for updates.
    const open = status && (status.state === 'open' || status.state === 'draft');
    if (open && status.base) this.prBases.set(m.id, status.base);
    else this.prBases.delete(m.id);
    this.emit({ type: 'pr', sessionId: m.id, status });
  }

  /** Hand an event to the agent as a turn of its own — unless the user is already in the middle of something. */
  private async deliverPrEvent(id: string, entry: PrWatchEntry, pending: PrPending) {
    const live = this.live.get(id);
    const busy =
      !live || !live.runtime.session.isIdle || live.status === 'running' || live.historyBusy || live.pending.size > 0;
    if (busy) return; // the next look tries again, so nothing is lost
    const m = this.meta(id);
    const merge = pending.event.kind === 'merge';
    const comments = !merge && (pending.event.kind === 'notes' || this.prBar.addressComments);
    const allowed = () =>
      this.prBar.enabled &&
      (merge
        ? this.prBar.autoMerge && !!m.autoMerge
        : !!m.autoFixCi &&
          (!pending.mark?.fix || this.prBar.fixCi) &&
          (!pending.mark?.conflict || this.prBar.resolveConflicts) &&
          (!comments || this.prBar.addressComments));
    if (!allowed()) return;
    live.prTurnAllowed = allowed;
    // Only a manual switch grants the watcher's git/forge command approval.
    live.prAutomation = merge || !m.agentArmedCi;
    try {
      const { disposition } = await this.prompt(
        id,
        { text: encodePrEvent(pending.event), attachments: [] },
        'followUp',
        'pr',
      );
      // Preflight can report 'started' before agent_start updates live.status. Only that run owns
      // the manual grant; handled/queued prompts get none, and agent_settled revokes it otherwise.
      if (disposition === 'started') {
        entry.watcher.accept(pending);
        if (pending.mark) {
          m.prAutoDone = { ...m.prAutoDone, ...pending.mark };
          this.save();
        }
      } else if (live.prTurnAllowed === allowed) {
        live.prAutomation = false;
        live.prTurnAllowed = undefined;
      }
    } catch (err) {
      if (live.prTurnAllowed === allowed) {
        live.prAutomation = false;
        live.prTurnAllowed = undefined;
      }
      this.emit({
        type: 'notify',
        sessionId: id,
        message: tr('ag.prEventFail', { error: err instanceof Error ? err.message : String(err) }),
        level: 'warning',
      });
    }
  }

  // ------------------------------------------------------------ CLI session import

  /** Sessions the pi CLI created for this project that the desktop does not know yet. */
  importable(projectPath: string): ImportableSession[] {
    const known = new Set(this.metas.map((m) => m.sessionFile).filter(Boolean));
    const out: ImportableSession[] = [];
    const walk = (dir: string, depth: number) => {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 2) walk(p, depth + 1);
        else if (e.name.endsWith('.jsonl') && !known.has(p)) {
          const info = readSessionHeader(p);
          if (info && path.resolve(info.cwd) === path.resolve(projectPath)) out.push({ file: p, ...info });
        }
      }
    };
    walk(this.opts.cliSessionsDir ?? path.join(this.agentDir, 'sessions'), 0);
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  async importSession(file: string): Promise<SessionMeta> {
    const info = readSessionHeader(file);
    if (!info) throw new Error('Not a pi session file');
    const root = await git.repoRoot(info.cwd);
    const branch = root ? await git.currentBranch(root) : null;
    let baseBranch = branch;
    let baseCommit = root ? await git.head(root) : null;
    // On a feature branch the earlier work is what the diff should show: measure from where it left the default branch.
    const trunk = root && branch && branch !== 'HEAD' ? await git.defaultBranch(root) : null;
    const fork = trunk && trunk !== branch ? await git.mergeBase(root!, trunk) : null;
    if (trunk && fork) {
      baseBranch = trunk;
      baseCommit = fork;
    }
    const meta: SessionMeta = {
      id: crypto.randomUUID(),
      kind: 'code',
      ...this.titleState(info.name || info.firstPrompt?.slice(0, 60) || 'Imported session', false, 'Imported session'),
      projectPath: info.cwd,
      cwd: info.cwd,
      branch,
      baseBranch,
      baseCommit,
      worktree: false,
      mode: 'auto',
      outputStyle: 'default',
      sessionFile: file,
      createdAt: info.mtime,
      updatedAt: info.mtime,
      pr: null,
      imported: true,
    };
    this.metas.unshift(meta);
    this.save();
    return meta;
  }

  // ------------------------------------------------------------ DeepSeek chat import

  /** What a DeepSeek export holds, with the conversations already in the sidebar marked. */
  scanChatExport(zip: string): DeepSeekExportSummary {
    const known = new Set(this.metas.map((m) => m.deepSeekId).filter(Boolean) as string[]);
    return scanDeepSeekExport(zip, known);
  }

  /** Import the chosen DeepSeek conversations as Chat sessions. */
  async importChats(request: DeepSeekImportRequest): Promise<SessionMeta[]> {
    const rootDir = appChatsDir(this.opts.dataDir);
    fs.mkdirSync(rootDir, { recursive: true });
    const known = new Set(this.metas.map((m) => m.deepSeekId).filter(Boolean) as string[]);
    const chats = await importDeepSeekChats({
      zip: request.zip,
      ids: request.ids,
      rootDir,
      onProgress: (done, total) => this.emit({ type: 'chat_import', done, total }),
    });
    const added: SessionMeta[] = [];
    for (const chat of chats) {
      // The converter writes before the host can skip: take back the folder a duplicate left behind.
      if (known.has(chat.sourceId)) {
        fs.rmSync(chat.cwd, { recursive: true, force: true });
        continue;
      }
      const meta: SessionMeta = {
        id: crypto.randomUUID(),
        kind: 'chat',
        // The conversation's own title belongs to the user's history: never rename it automatically.
        title: chat.title,
        autoName: false,
        titleLocked: true,
        autoNamed: false,
        nameAttempted: true,
        projectPath: chat.cwd,
        cwd: chat.cwd,
        branch: null,
        baseBranch: null,
        baseCommit: null,
        worktree: false,
        mode: 'auto',
        outputStyle: 'default',
        sessionFile: chat.sessionFile,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        pr: null,
        deepSeekId: chat.sourceId,
        ...(chat.pinned ? { pinned: true } : {}),
      };
      added.push(meta);
    }
    if (!added.length) return [];
    this.metas.push(...added);
    this.metas.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    this.save();
    for (const meta of added) this.emitMeta(meta);
    return added;
  }

  // ------------------------------------------------------------ Cherry Studio chat import

  /** What a Cherry Studio backup holds, with the conversations already in the sidebar marked. */
  scanCherryExport(path: string): CherryExportSummary {
    const known = new Set(this.metas.map((m) => m.cherryStudioId).filter(Boolean) as string[]);
    return scanCherryExport(path, known);
  }

  /** Import the chosen Cherry Studio conversations as Chat sessions. */
  async importCherryChats(request: CherryImportRequest): Promise<SessionMeta[]> {
    const rootDir = appChatsDir(this.opts.dataDir);
    fs.mkdirSync(rootDir, { recursive: true });
    const known = new Set(this.metas.map((m) => m.cherryStudioId).filter(Boolean) as string[]);
    const chats = await importCherryChats({
      path: request.path,
      ids: request.ids,
      rootDir,
      onProgress: (done, total) => this.emit({ type: 'chat_import', done, total }),
    });
    const added: SessionMeta[] = [];
    for (const chat of chats) {
      // The converter writes before the host can skip: take back the folder a duplicate left behind.
      if (known.has(chat.sourceId)) {
        fs.rmSync(chat.cwd, { recursive: true, force: true });
        continue;
      }
      const meta: SessionMeta = {
        id: crypto.randomUUID(),
        kind: 'chat',
        // The conversation's own title belongs to the user's history: never rename it automatically.
        title: chat.title,
        autoName: false,
        titleLocked: true,
        autoNamed: false,
        nameAttempted: true,
        projectPath: chat.cwd,
        cwd: chat.cwd,
        branch: null,
        baseBranch: null,
        baseCommit: null,
        worktree: false,
        mode: 'auto',
        outputStyle: 'default',
        sessionFile: chat.sessionFile,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        pr: null,
        cherryStudioId: chat.sourceId,
        ...(chat.pinned ? { pinned: true } : {}),
      };
      added.push(meta);
    }
    if (!added.length) return [];
    this.metas.push(...added);
    this.metas.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    this.save();
    for (const meta of added) this.emitMeta(meta);
    return added;
  }

  async shutdown() {
    this.shuttingDown = true;
    clearTimeout(this.idlePrTimer);
    for (const c of this.namers) c.abort();
    this.namers.clear();
    for (const c of this.sideRuns.values()) c.abort();
    this.sideRuns.clear();
    for (const c of this.suggesters.values()) c.abort();
    this.suggesters.clear();
    this.knowledge.dispose();
    this.minutes.dispose();
    await Promise.all([...this.live.keys()].map((id) => this.dispose(id)));
  }
}

/** A message the user typed, as opposed to a slash command or one an app feature injected. */
export function isPlainUserMessage(message: string): boolean {
  return (
    !!message.trim() &&
    !isPeerMessage(message) &&
    !isPrEvent(message) &&
    !isCommandMessage(message) &&
    !isTaskMessage(message)
  );
}

export interface TranscriptLine {
  role: 'user' | 'assistant' | 'toolResult';
  text: string;
}

/** Enough of a match to recognise it, without flooding the context the rebuild just cleared. */
const SNIPPET_BEFORE = 120;
const SNIPPET_AFTER = 260;
const TOOL_RESULT_CHARS = 600;

/** One line describing a tool call, including the argument that makes it findable again. */
function describeToolCall(block: { name?: string; arguments?: unknown }): string {
  const args =
    block.arguments && typeof block.arguments === 'object' ? (block.arguments as Record<string, unknown>) : {};
  const where = args.path ?? args.file_path ?? args.command ?? args.pattern ?? args.query;
  return `${block.name ?? 'tool'}(${typeof where === 'string' ? where : ''})`;
}

/** Everything one message contributed, so a search can match file paths and command lines too. */
function searchableText(message: { role: string; content?: unknown; toolName?: string }): string {
  const blocks: any[] = Array.isArray(message.content) ? message.content : [];
  const body = typeof message.content === 'string' ? message.content : '';
  if (message.role === 'user') {
    const text = decodeUserContent(message.content).text;
    return text.startsWith('[pi-desktop]') ? '' : text;
  }
  if (message.role === 'toolResult') {
    const text =
      body ||
      blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
    return `${message.toolName ?? 'tool'}: ${text.slice(0, TOOL_RESULT_CHARS)}`;
  }
  return [
    body,
    ...blocks.filter((b) => b.type === 'text').map((b) => b.text),
    ...blocks.filter((b) => b.type === 'toolCall').map(describeToolCall),
  ]
    .filter(Boolean)
    .join('\n');
}

/** The text around a match, on one line, marked so the model knows it is an excerpt. */
function snippet(text: string, at: number, length: number): string {
  const from = Math.max(0, at - SNIPPET_BEFORE);
  const piece = text
    .slice(from, Math.min(text.length, at + length + SNIPPET_AFTER))
    .replace(/\s+/gu, ' ')
    .trim();
  return `${from > 0 ? '…' : ''}${piece}${at + length + SNIPPET_AFTER < text.length ? '…' : ''}`;
}

/**
 * The messages of a session file that mention `query`, newest last, including tool calls and their
 * output: this is what a session reads when its own context was rebuilt from a handoff card.
 */
export function searchTranscript(file: string, query: string, limit: number): TranscriptLine[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const found: TranscriptLine[] = [];
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const entry = JSON.parse(line);
      const message = entry.type === 'message' ? entry.message : null;
      const role = message?.role;
      if (role !== 'user' && role !== 'assistant' && role !== 'toolResult') continue;
      const text = searchableText(message);
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      found.push({ role, text: snippet(text, at, needle.length) });
    }
  } catch {
    // A file that is half-written or gone simply has no readable history.
  }
  // The most recent matches are the ones that usually matter.
  return found.slice(-Math.max(1, Math.min(limit, 20)));
}

/** The text of the last `limit` user and assistant messages in a pi session file; tool traffic is left out. */
export function readTranscript(file: string, limit: number): TranscriptLine[] {
  const out: TranscriptLine[] = [];
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const entry = JSON.parse(line);
      const message = entry.type === 'message' ? entry.message : null;
      if (message?.role !== 'user' && message?.role !== 'assistant') continue;
      const blocks: any[] = Array.isArray(message.content) ? message.content : [];
      let text =
        typeof message.content === 'string'
          ? message.content
          : blocks
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join('');
      if (message.role === 'user') {
        text = decodeUserContent(message.content).text;
        if (text.startsWith('[pi-desktop]')) continue;
        const peer = decodePeerMessage(text);
        if (peer) text = `(message from session "${peer.fromTitle}") ${peer.text}`;
        // A turn the PR watcher started reads as what happened, not as a wall of instructions.
        const event = decodePrEvent(text);
        if (event) text = `(PR #${event.num} · ${event.summary}) ${event.instruction ?? ''}`.trim();
        const command = decodeCommandMessage(text);
        if (command) text = `(/${command.name}) ${command.prompt}`;
        const task = decodeTaskMessage(text);
        if (task) text = task.prompt;
      } else if (!text) {
        const tools = blocks.filter((b) => b.type === 'toolCall').map((b) => b.name);
        if (!tools.length) continue;
        text = `[used tools: ${[...new Set(tools)].join(', ')}]`;
      }
      out.push({ role: message.role, text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text });
    }
  } catch {
    // A file that is half-written or gone simply has no readable history.
  }
  return out.slice(-limit);
}

export function readSessionHeader(file: string): Omit<ImportableSession, 'file'> | null {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const header = JSON.parse(lines[0]);
    if (header.type !== 'session' || !header.cwd) return null;
    let firstPrompt: string | null = null,
      name: string | null = null;
    for (const line of lines.slice(1, 400)) {
      const e = JSON.parse(line);
      if (e.type === 'session_info' && e.name) name = e.name;
      if (!firstPrompt && e.type === 'message' && e.message?.role === 'user') {
        const c = e.message.content;
        firstPrompt =
          typeof c === 'string'
            ? c
            : (c || [])
                .filter((x: any) => x.type === 'text')
                .map((x: any) => x.text)
                .join('');
      }
    }
    return { cwd: header.cwd, id: header.id, name, firstPrompt, mtime: fs.statSync(file).mtimeMs };
  } catch {
    return null;
  }
}
