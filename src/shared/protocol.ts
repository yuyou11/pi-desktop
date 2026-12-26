// The typed contract between the three processes:
//
//   renderer ──IPC (preload bridge)──▶ main ──utilityProcess port──▶ agent host (pi SDK)
//
// Every renderer call is one entry of `Api`. Channels listed in HOST_CHANNELS are
// forwarded unchanged to the agent host; the rest are handled by the main process.
// Host → renderer traffic is a single stream of `HostEvent`s.
import type { ActivityLog } from './activity';
import type { BrowserTaskCommand, BrowserTaskDecision, BrowserTaskView } from './browser-task';
import type { ShortcutOverrides } from './shortcuts';
import type { PrBarSettings } from './pr-bar-settings';
import type { Attachment, DecodedUserContent, PromptSubmission } from './attachments';
import type { PresentedFile } from './presented';
import type { DeepSeekExportSummary, DeepSeekImportRequest } from './deepseek';
import type { CherryExportSummary, CherryImportRequest } from './cherry';
import type { Forge } from './forge';
import type { PeerMessage } from './peer-message';
import type { PetDef } from './pets';
import type { PersonaCard, PersonaDraft, PersonaTeam, PersonaTeamDraft } from './personas';
import type {
  KnowledgeBase,
  KnowledgeBaseDetail,
  KnowledgeDirectory,
  KnowledgeDraft,
  KnowledgeHit,
  KnowledgeImport,
  KnowledgeModelStatus,
  KnowledgePatch,
  KnowledgeProgress,
  KnowledgeSearchRequest,
} from './knowledge';
import type { ChannelsConfig, ChannelsState, WeixinLogin, WeixinStatus } from './channels';
import type { SoundEvent } from './sounds';
import type { ArtifactMeta } from './artifacts';
import type { ObjectStorageDraft, ObjectStorageInfo } from './storage';
import type { LanguageSetting, Locale } from './i18n';
import type { SearchEngine, WebSearchDraft, WebSearchInfo } from './web-search';
import type {
  RedactPreview,
  RedactSettings,
  RequestHookSettings,
  RequestQuery,
  RequestRecord,
  UsageQuery,
  UsageSummary,
} from './request-log';
import type {
  RemoteActive,
  RemoteConnectionDraft,
  RemoteConnectionInfo,
  RemoteLinkState,
  RemoteListing,
  RemoteWorkspaceMethod,
  RemoteServeSettings,
  RemoteServeState,
  RemoteTransferMethod,
  RemoteTransferResult,
} from './remote';
import type { ScheduledTask, TaskDraft } from './schedule';
import type { SearchResult } from './text-search';
import type { PromptTokens } from './usage';
import type { UpdateCheck, UpdateProgress } from './update';
import type {
  CustomSpeechConfig,
  LocalModelId,
  LocalModelProgress,
  LocalModelStatus,
  SpeechModelId,
} from './local-models';
import type { MinutesRecording } from './minutes';
import type { ContextCompressionMarker, ContextCompressionSettings } from './context-compression';

export type SessionKind = 'code' | 'work' | 'chat';
export type PermissionMode = 'auto' | 'default' | 'workspace' | 'plan' | 'bypass';
export type OutputStyle = 'default' | 'proactive' | 'concise' | 'explanatory' | 'learning';
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
/** models.json `thinkingLevelMap`: the provider value sent per level, null for unsupported. */
export type ThinkingLevelMap = Partial<Record<ThinkingLevel, string | null>>;
export type StreamingBehavior = 'steer' | 'followUp';

export const PERMISSION_MODES: readonly PermissionMode[] = ['auto', 'default', 'workspace', 'plan', 'bypass'];
export const OUTPUT_STYLES: readonly OutputStyle[] = ['default', 'proactive', 'concise', 'explanatory', 'learning'];
export const PERMISSION_CHOICES = ['Allow', 'Always allow', 'Deny'] as const;
export const PLAN_CHOICES = ['Approve & edit workspace', 'Approve, ask for edits', 'Keep planning'] as const;
export type PermissionChoice = (typeof PERMISSION_CHOICES)[number];
export type PlanChoice = (typeof PLAN_CHOICES)[number];

export interface PrSummary {
  num: number;
  url: string;
  state: string;
  draft: boolean;
}
export interface PrStatus extends PrSummary {
  ci: 'none' | 'pass' | 'fail' | 'pending';
  checks: { n: string; st: 'pass' | 'fail' | 'pending'; url?: string }[];
  comments: number;
  /** Everything below is what the composer's PR card shows; a token that cannot read it leaves it out. */
  title?: string;
  author?: string;
  additions?: number;
  deletions?: number;
  files?: number;
  /** Which host reported it (a GitLab merge request is a PR here); decides the CLI the prompts name. */
  forge?: Forge;
  /** The host's verdict on merging this branch; 'conflicting' is the one the card calls out. */
  mergeable?: 'clean' | 'conflicting' | 'unknown';
  /** Review state, so the bar can address a change request without waiting for CI to fail. */
  review?: 'approved' | 'changes' | 'required';
  /** The branch the PR merges into; it can differ from the session's base. */
  base?: string;
  /** Head commit: CI results belong to it, so auto-fix acts once per commit. */
  head?: string;
  updatedAt?: number;
}

/** One inline review thread on the PR's diff: where it sits and what was said. */
export interface PrThread {
  /** The first comment's GitHub id. */
  id: string;
  path: string;
  /** Line in the new file (`side: 'new'`) or the old one; null when GitHub no longer knows where it was. */
  line: number | null;
  side: 'old' | 'new';
  /** The code it was written against has since changed. */
  outdated: boolean;
  /** Marked resolved on the host. */
  resolved: boolean;
  comments: { id: string; author: string; body: string; url: string; at: number }[];
}

/** Last PR head (`<number>:<sha>`) handed to the agent for each kind of automation. */
export interface PrAutoDone {
  fix?: string;
  conflict?: string;
  merge?: string;
}

/** Longest session title kept: the rename tool and the inline editor cut at this, and the host enforces it. */
export const MAX_SESSION_TITLE = 80;
export const MAX_SESSION_DESCRIPTION = 240;

/** Immutable identity of the imported PR; its head can belong to a fork. */
export interface PrBinding {
  url: string;
  num: number;
  baseRepo: string;
  baseBranch: string;
  baseRemote: string;
  headRepo: string;
  headBranch: string;
  headRemote: string;
}
export type FromPrOptions = Pick<CreateSessionOptions, 'model' | 'thinking' | 'fastModel' | 'mode' | 'outputStyle'>;
export type FromPrStage = 'reading' | 'matching' | 'cloning' | 'fetching' | 'creating';
export type FromPrResult = { kind: 'folder'; repo: string } | { kind: 'session'; meta: SessionMeta };

export interface SessionMeta {
  id: string;
  kind: SessionKind;
  title: string;
  /** A short summary of the task and its latest progress, absent before there is work to describe. */
  description?: string;
  /** Pausing automatic updates keeps both fields as they are. On unless explicitly paused. */
  autoUpdateMetadata?: boolean;
  /** The title may be updated automatically. */
  autoName: boolean;
  /** The user renamed the session: never auto-name it again. */
  titleLocked: boolean;
  autoNamed: boolean;
  nameAttempted: boolean;
  projectPath: string;
  cwd: string;
  /** Work task running in a fresh temporary workspace. */
  scratch?: boolean;
  branch: string | null;
  baseBranch: string | null;
  baseCommit: string | null;
  worktree: boolean;
  model?: string | null;
  thinking?: ThinkingLevel | null;
  /** Opt-in is tied to the exact provider/model, never inherited by another model. */
  fastModel?: string;
  mode: PermissionMode;
  outputStyle: OutputStyle;
  sessionFile: string | null;
  createdAt: number;
  updatedAt: number;
  /** Latest assistant text response, independent of prompt or shell activity. */
  lastResponseAt?: number;
  pr: PrSummary | null;
  /** The persona card this session speaks as, if any. The card is read fresh every turn. */
  personaId?: string | null;
  /** Knowledge bases the user attached to this conversation; absent means none. */
  knowledgeBaseIds?: string[];
  prBinding?: PrBinding;
  /** The branch Pi created, even if the user later switches branches. */
  ownedPrBranch?: string;
  /** Session switches: handle CI failures, merge conflicts and review comments, or merge once ready. */
  autoFixCi?: boolean;
  /** Agent-enabled CI events use normal tool permissions, unlike an explicit PR-bar grant. */
  agentArmedCi?: boolean;
  autoMerge?: boolean;
  prAutoDone?: PrAutoDone;
  archived?: boolean;
  /** Pinned by the user: listed above the others in the sidebar. */
  pinned?: boolean;
  imported?: boolean;
  /** The DeepSeek export conversation this session was imported from (see `@shared/deepseek`). */
  deepSeekId?: string;
  /** The Cherry Studio conversation this session was imported from (`topic:<id>` or `agent:<id>`). */
  cherryStudioId?: string;
  /** The session this one was spun off from (a suggested task), for the sidebar. */
  parentId?: string;
  /** Runs in a worktree the user made themselves: Pi-studio never deletes it. */
  external?: boolean;
  /** The worktree still has to be created; the first start does it (so creating a session never waits for git). */
  worktreeSetup?: { root: string; base: string };
  /** What the user did with each suggested task, keyed `<toolCallId>:<index>`. */
  suggestions?: Record<string, { state: 'started' | 'here' | 'dismissed'; sessionId?: string }>;
}
export interface SessionSummary extends SessionMeta {
  status: 'idle' | 'running';
}

export interface CreateSessionOptions {
  kind: SessionKind;
  /** Code: the project. Work: the folder, or null for a temporary workspace. */
  projectPath: string | null;
  worktree?: boolean;
  title?: string;
  autoName?: boolean;
  model?: string | null;
  thinking?: ThinkingLevel | null;
  fastModel?: string;
  mode?: PermissionMode;
  outputStyle?: OutputStyle;
  /** Code: use this existing worktree of the project instead of creating one. */
  adoptPath?: string;
  /** Code: the branch (or ref) the new worktree starts from; the project's current HEAD when omitted. */
  baseRef?: string;
  /** Persona card the session adopts; null or omitted means no persona. */
  personaId?: string | null;
  /** Knowledge bases chosen on the new-conversation screen; unknown ids are dropped. */
  knowledgeBaseIds?: string[];
  parentId?: string;
}

/** What deleting a session would throw away, for the confirmation. */
export interface SessionCleanup {
  /** A worktree Pi-studio made for the session, removed with it. */
  worktree: string | null;
  branch: string | null;
  dirty: number;
  /** Commits only this session's branch has (not pushed, not in the base). */
  unpushed: number;
}
export interface SessionRemoval {
  worktreeRemoved: boolean;
  /** The branch stays when it holds commits that exist nowhere else. */
  branchKept: string | null;
}

/** The submitting window's New Session choices, scoped to the possible Code destinations. */
export interface WorkspaceDefaults {
  worktree: boolean;
  projects: Record<string, { baseRef?: string; adoptPath?: string }>;
}

/** A self-contained handoff, started explicitly or offered as a suggestion first. */
export interface SpawnTask {
  worktree?: boolean;
  baseRef?: string;
  title: string;
  prompt: string;
  /** Run it as a Code session in this folder, one of the Work project's linked Code folders; absent: beside the suggesting session. */
  codeFolder?: string;
}

/** One stage of getting a session ready, shown while it starts. */
export interface SetupStep {
  id: 'worktree' | 'agent';
  label: string;
  state: 'pending' | 'running' | 'done' | 'error';
  detail?: string;
}

/** A folder that is a linked git worktree of another repository. */
export interface WorktreeInfo {
  /** This worktree's own folder. */
  path: string;
  /** The main checkout of the repository it belongs to. */
  mainRoot: string;
  branch: string | null;
}
export type AddProjectResult =
  | { kind: 'added'; project: Project }
  /** The folder is a worktree: ask the user how to treat it, then call `projects:adoptWorktree`. */
  | { kind: 'worktree'; info: WorktreeInfo; known: boolean }
  | null;

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  supportsFast?: boolean;
  input?: string[];
  cost?: { input?: number; output?: number };
}

/** Minimal shape of pi's persisted/streamed messages that the UI reads. */
export interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
}
/** A successful nested write/edit, projected from the host's file journal (not the shortened script preview). */
export interface NestedFileOutput {
  toolCallId: string;
  path: string;
  kind: 'write' | 'edit';
  /** Outside git the transcript itself supplies the diff. */
  content?: FileContent;
}

/** Display data for a tool executed inside Codemode, not a model-facing tool result. */
export interface ScriptToolResult {
  parentToolCallId: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: { content: ContentBlock[]; details?: Record<string, unknown> };
  isError: boolean;
}

export interface AgentMessage {
  scriptTools?: ScriptToolResult[];
  nestedFileOutputs?: NestedFileOutput[];
  /** SDK record of calls made inside another tool. Arguments may be omitted by its size cap. */
  nestedCalls?: {
    calls: {
      id: string;
      name: string;
      arguments?: Record<string, unknown>;
      status: 'ok' | 'error' | 'unfinished';
      error?: string;
    }[];
  };
  /** Stable pi entry ID for history actions; never sent to the model. */
  entryId?: string;
  role: 'user' | 'assistant' | 'toolResult' | 'custom' | 'bashExecution' | string;
  content?: string | ContentBlock[];
  timestamp?: number;
  stopReason?: string;
  errorMessage?: string;
  usage?: { input?: number; output?: number; [key: string]: unknown };
  toolCallId?: string;
  toolName?: string;
  details?: any;
  isError?: boolean;
  display?: boolean;
  customType?: string;
  [key: string]: unknown;
}

/** A pi AgentSessionEvent with streaming partials stripped (like pi's JSON mode). */
export interface PiEvent {
  type: string;
  [key: string]: any;
}

/** One message of a side chat (/btw): a question about the session that never enters its context. */
export interface SideTurn {
  role: 'user' | 'assistant';
  text: string;
  /** User turns: the passage of the conversation the question is about. */
  quote?: string;
}
/** A suggested Work task: the card's label and the prompt it puts in the composer. */
export interface WorkIdea {
  label: string;
  prompt: string;
}

export interface SideChatSummary {
  id: string;
  /** Derived from the first question; empty until it is asked. */
  title: string;
}

/** A host-held conversation separate from the session transcript. */
export interface SideChat extends SideChatSummary {
  sessionId: string;
  turns: SideTurn[];
  busy: boolean;
  error?: string;
  /** A passage waiting to go with the next question. */
  quote: string | null;
}

export interface SessionStats {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
}

/** One step a subagent took, for its transcript. */
export type SubagentStep =
  | { kind: 'tool'; id: string; name: string; label: string; status: 'running' | 'done' | 'err' }
  | { kind: 'text'; text: string };

/** Live progress of a `task` subagent (also kept in the final tool result details). */
export interface SubagentProgress {
  startedAt: number;
  endedAt?: number;
  tokens: number;
  toolUses: number;
  /** What it is doing right now, e.g. "Running a command". */
  activity: string;
  steps: SubagentStep[];
}

/** A background task (subagent or shell command) that changed after its tool call returned. */
export interface TaskUpdate {
  /** The tool call that started the task. */
  toolCallId: string;
  state: 'running' | 'done' | 'err' | 'stopped';
  progress: SubagentProgress;
  summary: string;
  /** Final report (subagent) once the task is over. */
  text?: string;
  /** Shell tasks: the command's output so far (tail). */
  shell?: { output: string; exitCode?: number | null };
}

/** A subagent identity as the settings page edits it. */
export interface AgentConfig {
  name: string;
  description: string;
  /** The role instructions (system prompt addendum). */
  body: string;
  model?: string;
  tools?: string[];
  source: 'builtin' | 'user';
  /** A user file replaces the built-in of the same name. */
  overrides?: boolean;
}
export interface AgentDraft {
  /** The name being edited, so a rename moves the file. */
  originalName?: string;
  name: string;
  description: string;
  body: string;
  model?: string | null;
  tools?: string[];
}
/** A tool a subagent allowlist can name. */
export interface ToolOption {
  name: string;
  description: string;
}
export interface AgentCatalog {
  agents: AgentConfig[];
  /** The folder holding the user's agent files. */
  dir: string;
}

// ---- Customize: skills, connectors (MCP servers) and plugins (pi packages)
export type CustomizeScope = 'user' | 'project' | 'package';
export interface SkillInfo {
  name: string;
  description: string;
  /** The SKILL.md (or standalone .md) file. */
  file: string;
  scope: CustomizeScope;
  /** Package source or folder it came from. */
  origin: string;
  /** Switched off in settings: it stays on disk but pi does not load it. */
  disabled: boolean;
  /** Frontmatter `disable-model-invocation`: only usable through /skill:name. */
  manualOnly: boolean;
}
export interface ConnectorTool {
  name: string;
  description: string;
}
export interface ConnectorInfo {
  name: string;
  /** Provided by Pi-studio itself: it can only be enabled or disabled, never edited or removed. */
  builtin?: boolean;
  /** Where the server is defined; a project override keeps the user definition as its scope. */
  scope: 'user' | 'project';
  /** A project override entry in `.pi/mcp.json` adjusts this user-scoped server. */
  overridden: boolean;
  transport: 'stdio' | 'http';
  /** Command line or URL, for display. */
  target: string;
  /** What the edit form starts from. */
  command?: string;
  args?: string[];
  url?: string;
  /** `KEY=value` (stdio env) or `Header: value` (http headers). */
  pairs: string[];
  description?: string;
  enabled: boolean;
  /** Whether Chat sessions load this server; off by default. */
  chatAvailable: boolean;
  exposure: McpExposure;
  timeout?: number;
  protocol?: McpProtocol;
  cwd?: string;
  toolExposure?: Record<string, McpExposure>;
  auth?: { provider: string };
  oauth?: Record<string, unknown>;
  /** Tools seen in a connected session (kept in Pi-studio's own cache). */
  tools: ConnectorTool[];
}
export interface ConnectorDraft {
  /** The name being edited, so a rename rewrites the entry. */
  originalName?: string;
  name: string;
  scope: 'user' | 'project';
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  /** KEY=VALUE for stdio env, or Header: value pairs for http. */
  pairs?: string[];
  description?: string;
  /** `true` makes the server available in Chat sessions; `false` clears it (the default). */
  chatAvailable?: boolean;
  exposure?: McpExposure;
  /** `null` clears a field; `undefined` leaves the stored value as it is. */
  timeout?: number | null;
  protocol?: McpProtocol | null;
  cwd?: string | null;
  toolExposure?: Record<string, McpExposure> | null;
  auth?: { provider: string } | null;
  oauth?: Record<string, unknown> | null;
}
export interface PluginInfo {
  source: string;
  scope: 'user' | 'project';
  installedPath?: string;
  /** Resource filters are set on the entry, so some of it may not load. */
  filtered: boolean;
}
/** What a package can bring; each kind is a filter list on the settings entry. */
export const PLUGIN_RESOURCE_KINDS = ['extensions', 'skills', 'prompts', 'themes'] as const;
export type PluginResourceKind = (typeof PLUGIN_RESOURCE_KINDS)[number];
export interface PluginResource {
  kind: PluginResourceKind;
  /** Absolute path of the file. */
  path: string;
  /** Path inside the package, shown to the user. */
  name: string;
  enabled: boolean;
}
/**
 * A desktop plugin: a pi package whose package.json carries a `piDesktop` section, so one install can
 * bring agent capabilities (`pi.extensions`) and desktop ones (pages, and later cards and actions).
 */
export const PLUGIN_API_VERSION = 1;
/**
 * What a plugin may do; anything outside this list is refused where it is used. Only capabilities this
 * app actually implements are listed: a permission a plugin could ask for but never get would be a lie.
 */
export const PLUGIN_PERMISSIONS = ['session:read', 'session:prompt', 'notify', 'storage', 'host:call'] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];
export const isPluginPermission = (value: unknown): value is PluginPermission =>
  typeof value === 'string' && (PLUGIN_PERMISSIONS as readonly string[]).includes(value);

/** A value a plugin's own code may hand back over the RPC: what survives the IPC and postMessage boundary. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/**
 * What a plugin sends out: a message for the user, data for its own pages, or the reason it could not
 * load. It travels the same stream as session events, so a remote window would see it too.
 */
export type PluginEvent =
  | { kind: 'notify'; message: string; level: 'info' | 'warning' | 'error' }
  | { kind: 'data'; name: string; payload: JsonValue }
  | { kind: 'error'; message: string };

/** One sidebar page a plugin brings; `entry` is an HTML file inside the package. */
export interface PluginPage {
  id: string;
  title: string;
  entry: string;
  /** The sidebar modes that show it; both when omitted. */
  views?: SessionKind[];
}
export interface PluginContributions {
  pages: PluginPage[];
}
/** The parsed `piDesktop` section, as `@shared/plugin-manifest` accepts it. */
export interface DesktopPluginManifest {
  apiVersion: number;
  id: string;
  permissions: PluginPermission[];
  /** The module that runs in the agent host and answers `pidesk.host.call`; null when it has none. */
  host: string | null;
  contributions: PluginContributions;
}
/** One installed plugin, as the Customize page lists it; the registry adds what the user decided. */
export interface DesktopPluginInfo {
  id: string;
  /** The pi package it came from (`npm:…`, `git:…` or a folder). */
  source: string;
  scope: 'user' | 'project';
  /** The installed package folder. */
  root: string;
  name: string;
  description: string;
  version: string;
  permissions: PluginPermission[];
  /** Path of the host entry inside the package; null when it has none. */
  host: string | null;
  contributions: PluginContributions;
  /** The user turned it on. */
  enabled: boolean;
  /** What the user agreed to; a permission outside it is refused. */
  granted: PluginPermission[];
  /** Enabled, fully granted and free of errors: the plugins that actually load. */
  ready: boolean;
  /** Enabled, but the manifest now asks for more than the user agreed to (after an upgrade). */
  needsGrant: boolean;
  /** Why it cannot load; null when nothing is wrong with the package itself. */
  error: string | null;
}

export interface PromptInfo {
  name: string;
  description: string;
  file: string;
  scope: CustomizeScope;
}
export interface CustomizeCatalog {
  skills: SkillInfo[];
  connectors: ConnectorInfo[];
  plugins: PluginInfo[];
  prompts: PromptInfo[];
  /** Folders for the "open folder" buttons. `agentsSkills` is the `~/.agents/skills` folder shared with Codex and opencode. */
  dirs: { agent: string; skills: string; agentsSkills: string; prompts: string };
  /** Claude Code skills found on this machine that the user has neither imported nor declined; null when there is nothing to offer. */
  claudeSkills: { dir: string; count: number } | null;
  /** Project that project-level entries belong to; null when none is selected. */
  project: string | null;
  /** Project resources only load once the project is trusted. */
  projectTrusted: boolean;
}
/** Which skills folder a new skill goes in: pi's own (`.pi/skills`) or the one shared with other agents (`.agents/skills`). */
export type SkillHome = 'pi' | 'agents';
export interface SkillDraft {
  name: string;
  description: string;
  body: string;
  scope: 'user' | 'project';
  /** Defaults to pi's own folder. */
  home?: SkillHome;
}

/** A prompt template: `/name` in the input box expands to `body`. */
export interface PromptDraft {
  name: string;
  description: string;
  body: string;
  scope: 'user' | 'project';
  /** Editing: the file this command was loaded from; saving replaces it (and renames it if the name changed). */
  file?: string;
}

/** Estimated split of the context window (like Claude Code's /context). */
export interface ContextBreakdown {
  contextWindow: number;
  used: number;
  /** False when the total comes from the last model response, true when it is all estimated. */
  estimated: boolean;
  /** Prompt tokens of the session's model calls so far; the cache hit rate comes from them. */
  cache: PromptTokens;
  /** Session spend in dollars so far: each call's tokens at its model's prices. */
  cost: number;
  categories: {
    key: 'messages' | 'mcp' | 'extension' | 'system' | 'skills' | 'memory' | 'prompt' | 'buffer' | 'free';
    label: string;
    tokens: number;
  }[];
  /** Per-item detail for the expandable sections. */
  items: { group: 'mcp' | 'extension' | 'system' | 'skills' | 'memory'; name: string; tokens: number }[];
}

/** What a session shows beside its transcript: the facts that change under an open view. */
export interface SessionState {
  model: string | null;
  thinking: ThinkingLevel | null;
  levels: ThinkingLevel[];
  stats: SessionStats | null;
}

export interface OpenSessionResult extends SessionState {
  queuedPeers: PeerMessage[];
  meta: SessionMeta;
  messages: AgentMessage[];
  /** Assistant message still streaming now: pi appends it to `messages` only at message_end. */
  streamingMessage?: AgentMessage;
  isStreaming: boolean;
  /** A compaction is running: the session is busy, but not in a turn. */
  isCompacting: boolean;
  /** Messages the latest compaction summarized away: they are no longer in `messages`, but still in the session file. */
  hiddenMessages: number;
  /** Messages an idle rebuild dropped from the context: also not in `messages`, also still in the session file. */
  handoffMessages: number;
  /** Interactive requests still waiting for an answer (e.g. after a window reload). */
  pending: UiRequest[];
}

export interface SlashCommand {
  name: string;
  description?: string;
  source: string;
}

/** `!command` in the composer: run one command in the shell the session's own commands use. */
export interface BashRunOptions {
  /** `!!command`: the result stays in the transcript but out of the model's context. */
  excludeFromContext?: boolean;
  /** Echoed in each `bash_execution_update` event, so the view can stream it into the right item. */
  id?: string;
}

/** What one such command returns (pi's BashResult). */
export interface BashRunResult {
  /** Combined stdout and stderr, possibly truncated. */
  output: string;
  exitCode?: number;
  cancelled: boolean;
  truncated: boolean;
  /** Where the untruncated output was written, when it was. */
  fullOutputPath?: string;
}

export interface FileChange {
  path: string;
  status: 'A' | 'M' | 'D';
  binary: boolean;
  add: number;
  del: number;
  /** Changes whenever the file's contents may have: what a cached copy of them is keyed by. */
  rev: string;
}

/** Both sides of a changed file, read when the Diff panel gets to it. `binary`: too big or not text. */
export interface FileContent {
  before: string | null;
  after: string | null;
  binary: boolean;
}

/** One commit on the session's branch, as the Diff panel's commit list shows it. */
export interface CommitInfo {
  hash: string;
  short: string;
  subject: string;
  author: string;
  date: string;
}

/** A selectable local or remote-tracking branch and its tip commit. */
export interface BranchInfo extends CommitInfo {
  name: string;
}

/** Read-only Diff comparisons; these never change the session's branch or PR target. */
export type GitDiffBase = { kind: 'branch'; ref: string | null } | { kind: 'lastCommit' };
export type DiffBase = GitDiffBase | { kind: 'lastTurn' };

/** Exact before/after contents recorded by write/edit tools, rather than a Git base. */
export interface SnapshotChange extends FileChange, FileContent {}

export interface DiffComparison {
  /** Resolved once for both the listing and subsequent lazy content reads. */
  base: string | null;
  files: (FileChange | SnapshotChange)[];
  commits: CommitInfo[];
}

/** How the branch bar brings the base branch's new commits into the current branch. */
export type SyncStrategy = 'merge' | 'rebase';

/** Live working-tree state: what the composer's branch bar reports (never the session base). */
export interface GitState {
  /** Paths with uncommitted changes, untracked files included. */
  dirty: string[];
  /** Commits HEAD has that its upstream branch does not. */
  ahead: number;
  /** Commits its upstream branch has that HEAD does not (as of the last fetch). */
  behind: number;
  /** Commits the session's base branch has that HEAD does not. */
  baseBehind: number;
  /** The ref `baseBehind` was measured against: the open PR's target when there is one, else the session base. */
  base: string | null;
  /** Upstream ref, or null when the branch tracks nothing yet. */
  upstream: string | null;
  /** Whether this repository has a configured remote. */
  hasRemote?: boolean;
  /** The code host `origin` points at, when its name says so. */
  forge?: Forge;
}

/** Everything the Diff panel and branch bar need, in one round trip. */
export interface ChangeSet {
  /** Whether the session folder is inside a git repository; without one there is nothing to diff. */
  repo: boolean;
  /** Files changed since the session's base commit (the Diff panel's view). */
  files: FileChange[];
  state: GitState;
}

export interface ImportableSession {
  file: string;
  cwd: string;
  id: string;
  name: string | null;
  firstPrompt: string | null;
  mtime: number;
}

export interface Project {
  path: string;
  name: string;
  addedAt: number;
}

export const CODE_PROJECT_POLICIES = ['auto', 'ask', 'never'] as const;
export type CodeProjectPolicy = (typeof CODE_PROJECT_POLICIES)[number];
export type CodeProjectResolution = 'linked' | 'ask' | 'skipped';

export interface ProjectLink {
  title: string;
  url: string;
}

/** A Work folder with what makes it a project: standing context every session in it starts with. */
export interface WorkProject extends Project {
  description?: string;
  /** Applied to every session in the folder. */
  instructions?: string;
  links?: ProjectLink[];
  /** Code projects (folders) that belong to this project: where coding work found in a Work task can be assigned. */
  codeFolders?: string[];
  /** Pre-split memory, archived for the Projects page only. Never sent to the model. */
  memory?: string;
  /** Editable notes scoped to Chat and Code respectively. */
  chatMemory?: string;
  codeMemory?: string;
}

/** Kinds that work inside a project folder. A chat has no project, so it has no memory field. */
export type ProjectKind = 'work' | 'code';
export const PROJECT_MEMORY_FIELD = { work: 'chatMemory', code: 'codeMemory' } as const satisfies Record<
  ProjectKind,
  keyof WorkProject
>;

/** What the Projects page edits; absent fields stay as they are. */
export type WorkProjectPatch = Partial<
  Pick<
    WorkProject,
    'name' | 'description' | 'instructions' | 'links' | 'codeFolders' | (typeof PROJECT_MEMORY_FIELD)[ProjectKind]
  >
>;

export const PROJECT_LIMITS = {
  name: 80,
  description: 500,
  instructions: 16_000,
  memory: 16_000,
  links: 20,
  url: 2000,
  codeFolders: 10,
} as const;

export type AttachmentSource = { path: string } | { name: string; mimeType: string; data: string };
export interface AttachmentImportResult {
  attachments: Attachment[];
  errors: { name: string; message: string }[];
}
export interface ClipboardImportResult extends AttachmentImportResult {
  hasFiles: boolean;
  text?: string;
}

// ------------------------------------------------------------ interactive requests

export const QUESTION_LIMITS = { questions: 4, optionsMin: 2, optionsMax: 4, header: 12 } as const;

export interface QuestionOption {
  label: string;
  description?: string;
  /** Markdown shown beside the options while this one is highlighted; single-select questions only. */
  preview?: string;
}

export interface Question {
  question: string;
  /** Short tab label. */
  header: string;
  multiSelect: boolean;
  options: QuestionOption[];
}

/** What the user chose for one question: option labels, plus their own words when they picked "Other". */
export interface QuestionAnswer {
  selected: string[];
  other?: string;
}

/** Questions the agent asks the user. Permission, plan and questions prompts come from desktop-kit. */
export type UiRequest =
  | {
      id: string;
      kind: 'permission';
      toolCallId: string;
      title: string;
      /** One plain-language sentence describing the command's effect. */
      commandSummary?: string;
      /** False when one-off approval is required; hides the “Always allow” choice. */
      allowAlways?: boolean;
    }
  | { id: string; kind: 'plan'; toolCallId: string; title: string }
  | { id: string; kind: 'questions'; toolCallId: string; title: string; questions: Question[] }
  | { id: string; kind: 'select'; title: string; options: string[] }
  | { id: string; kind: 'confirm'; title: string; message: string }
  | { id: string; kind: 'input' | 'editor'; title: string; placeholder?: string; prefill?: string };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** A request before the host gives it an id. */
export type UiRequestInput = DistributiveOmit<UiRequest, 'id'>;

export interface UiResponse {
  value?: string;
  /** One entry per question, in order (answers to a `questions` request). */
  answers?: QuestionAnswer[];
  confirmed?: boolean;
  cancelled?: boolean;
}

// ------------------------------------------------------------ host → renderer events

/**
 * Host-owned data a view can show. The host announces a change with one `changed` event and the views that
 * display that resource read it again from the host, so the data lives in one place and no view keeps a copy
 * it has to keep in step. The announce comes from whichever process owns the data: the agent host (models,
 * tasks, customize, artifacts, activity, a model's project notes) or the main process (projects, Work folders).
 * A new resource: name it here, announce it where it is written, subscribe in its views.
 */
export const HOST_RESOURCES = [
  'models',
  'tasks',
  'projects',
  'workFolders',
  'codeProjectPolicy',
  'customize',
  'sessionResources',
  'plugins',
  'artifacts',
  'activity',
  'sideChats',
  'browserTasks',
  'channels',
  'personas',
  'knowledge',
  'localModels',
  'minutes',
] as const;
export type HostResource = (typeof HOST_RESOURCES)[number];

export type HostEvent =
  | { type: 'pi'; sessionId: string; event: PiEvent }
  | { type: 'ui_request'; sessionId: string; request: UiRequest }
  | { type: 'ui_resolved'; sessionId: string; requestId: string; label: string }
  | { type: 'status'; sessionId: string; status: 'idle' | 'running' }
  /** Fresh PR state from the host's watcher: the bar reads this instead of polling `gh` itself. */
  | { type: 'pr'; sessionId: string; status: PrStatus | null }
  /** The repository's remotes were fetched: the bar's behind counts may have changed. */
  | { type: 'git_fetched'; sessionId: string }
  /** Live progress of a knowledge-base index run or the shared model download. */
  | { type: 'knowledge'; update: KnowledgeProgress }
  /** Live progress of a local model download shown in Settings → Local models. */
  | { type: 'localModel'; update: LocalModelProgress }
  /** A minutes recording was created, changed status, gained text, or was saved. */
  | { type: 'minutes'; recording: MinutesRecording }
  | { type: 'meta'; sessionId: string; meta: SessionMeta }
  /** The session was permanently deleted; views drop it from their lists. */
  | { type: 'removed'; sessionId: string }
  /** A model-requested child launch. Only a view still showing the source should follow it. */
  | ({ type: 'session_launch'; sessionId: string; launchId: string } & (
      | { phase: 'starting'; kind: SessionKind; prompt: string }
      | { phase: 'created'; meta: SessionMeta }
      | { phase: 'failed'; error: string }
    ))
  /** Progress of an in-flight import before there is a session id. */
  | { type: 'pr_import'; requestId: string; stage: FromPrStage }
  /** How far a chat-history import has got; the picker shows it while it waits. */
  | { type: 'chat_import'; done: number; total: number }
  /** Start-up progress of a session; null once it is ready. */
  | { type: 'setup'; sessionId: string; steps: SetupStep[] | null }
  | {
      type: 'notify';
      sessionId: string;
      message: string;
      level: 'info' | 'warning' | 'error';
      /** The submission a failed prompt belonged to, so its draft can be restored. */
      clientId?: string;
    }
  /** Context compression changed the next request without touching the transcript. */
  | ({ type: 'context_compressed'; sessionId: string } & ContextCompressionMarker)
  | { type: 'task'; sessionId: string; update: TaskUpdate }
  | { type: 'side'; sessionId: string; chat: SideChat }
  /** Host-owned data changed: the views showing that resource read it again. */
  | { type: 'changed'; resource: HostResource }
  | {
      type: 'auth_prompt';
      loginId: string;
      provider: string;
      providerName: string;
      requestId: string;
      prompt: AuthPrompt;
    }
  /** Out-of-band login progress: browser URL, device code, status text. */
  | { type: 'auth_event'; loginId: string; provider: string; event: AuthEvent }
  | { type: 'editor_text'; sessionId: string; text: string }
  /** The model declared deliverables; the card at the end of the reply lists them. */
  | { type: 'session_outputs'; sessionId: string; files: PresentedFile[] }
  | { type: 'extension_error'; sessionId: string; error: string }
  /** A desktop plugin said something: its pages and the windows react (see `PluginEvent`). */
  | { type: 'plugin'; pluginId: string; event: PluginEvent }
  /** The link to the remote host the windows are showing changed (only while one is active). */
  | { type: 'remote_link'; state: RemoteLinkState }
  /** Output and exit of a terminal the serving Desktop runs for a remote client; the client turns them into its own `terminal:*` pushes. */
  | { type: 'terminal_data'; id: string; data: string }
  | { type: 'terminal_exit'; id: string; code: number }
  | { type: 'host_exit'; code: number | null; stderr: string };

// ------------------------------------------------------------ settings and app info

// ------------------------------------------------------------ model management

/** How a provider can be authenticated (pi's AuthType). */
export type AuthType = 'oauth' | 'api_key';
/** API families pi can talk to for a models.json endpoint. */
export type EndpointApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai';

/** USD per million tokens, pi's model cost shape. */
export interface ModelCost {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** Metadata that can be filled from models.dev (or the endpoint itself) for one model id. */
export interface ModelMeta {
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  thinkingLevelMap?: ThinkingLevelMap;
  input?: string[];
  cost?: ModelCost;
  /** Where the metadata came from. */
  source?: 'models.dev' | 'endpoint' | 'manual';
}

/** One provider pi knows about, built in or declared in models.json. */
export interface ProviderInfo {
  id: string;
  name: string;
  /** Sign in with an account (OAuth). */
  oauth: boolean;
  oauthName?: string;
  /** The OAuth login is backed by a subscription (ChatGPT, Claude Pro/Max, Copilot…). */
  subscription?: boolean;
  /** The provider accepts an API key. */
  apiKey: boolean;
  /** The provider has an interactive API-key setup (others are ambient only: env vars, cloud credentials). */
  apiKeyLogin: boolean;
  configured: boolean;
  /** Which method the current credential used. */
  authType?: AuthType;
  /** Human-readable status source, e.g. "stored credential", "ANTHROPIC_API_KEY". */
  source?: string;
  /** A stored credential exists, so it can be removed here. */
  credential: boolean;
  /** Declared in models.json (custom endpoint or built-in override). */
  custom: boolean;
  /** Chat models this provider currently offers. */
  models: number;
}

export interface EndpointModel extends ModelMeta {
  id: string;
  /** Overrides model-ID detection for this endpoint. */
  supportsFast?: boolean;
  /**
   * Per-model protocol override. pi's models.json accepts `api` and `baseUrl` on a model, which is how
   * one gateway (OpenCode Go) can serve the same catalog over chat-completions, responses, messages and
   * google endpoints: each model keeps the protocol and base URL its catalog row declares.
   */
  api?: string;
  baseUrl?: string;
}

/** A models.json provider, as the settings UI edits it. */
export interface EndpointInfo {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
  /** The id is a built-in provider whose base URL (and models) this entry overrides. */
  builtin: boolean;
  /** A credential resolves for this provider (stored in auth.json, in models.json, or from env). */
  keySet: boolean;
  keySource?: string;
  models: EndpointModel[];
  /** models.json fields this editor does not manage (headers, compat, modelOverrides…). */
  extra: string[];
}

export interface ModelCatalogInfo {
  providers: ProviderInfo[];
  endpoints: EndpointInfo[];
  paths: { agentDir: string; auth: string; models: string };
  /** When the models.dev catalog used for alignment was last fetched. */
  catalogAt: number | null;
  /** Problems loading models.json or the catalog. */
  errors: string[];
}

/** A provider's own connection details and models, for the chooser that restricts a built-in provider. */
export interface ProviderModels {
  /** The provider's base URL; empty when pi derives it per model or per region. */
  baseUrl: string;
  models: EndpointModel[];
}

/** What the endpoint editor sends back to the host. */
export interface EndpointDraft {
  id: string;
  name?: string;
  baseUrl: string;
  api: string;
  /** A new API key to store for this provider (auth.json), never written to models.json. */
  apiKey?: string;
  /** Remove the stored credential for this provider. */
  removeKey?: boolean;
  models: EndpointModel[];
}

/** API families the endpoint editor offers; models.json accepts others too. */
export const ENDPOINT_APIS: readonly EndpointApi[] = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
];

export interface EndpointDiscovery {
  models: EndpointModel[];
  error?: string;
}

/** A question pi's login flow asks while authenticating. */
export interface AuthPrompt {
  type: 'text' | 'secret' | 'select' | 'manual_code';
  message: string;
  placeholder?: string;
  options?: { id: string; label: string; description?: string }[];
}

/** Out-of-band progress from a login flow. */
export type AuthEvent =
  | { type: 'info'; message: string; links?: { url: string; label?: string }[] }
  | { type: 'auth_url'; url: string; instructions?: string }
  | {
      type: 'device_code';
      userCode: string;
      verificationUri: string;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }
  | { type: 'progress'; message: string };

export type ThemeSetting = 'light' | 'dark' | 'system';
/** The colour scheme; light/dark is `theme`'s job, so each palette carries both. */
export const PALETTES = ['default', 'blue', 'green', 'vscode'] as const;
export type Palette = (typeof PALETTES)[number];
/** The palette a new install starts with. */
export const DEFAULT_PALETTE: Palette = 'blue';
/** Page background per palette: the window paints before the renderer does, and the theme preview tiles use it. */
export const PALETTE_BG: Record<Palette, { light: string; dark: string }> = {
  default: { light: '#faf9f5', dark: '#262624' },
  blue: { light: '#f2f5fa', dark: '#161c26' },
  green: { light: '#f2f7f2', dark: '#17201b' },
  vscode: { light: '#ffffff', dark: '#1e1e1e' },
};
/**
 * The page background and accent of each palette, mirroring `--background` / `--primary` in
 * `styles/globals.css`. The splash paints before that stylesheet arrives, so this is the only
 * way it can use the right colors on the first frame.
 */
export const PALETTE_THEME: Record<
  Palette,
  { light: { background: string; primary: string }; dark: { background: string; primary: string } }
> = {
  default: {
    light: { background: '#f4f3ee', primary: '#c96442' },
    dark: { background: '#262624', primary: '#d97757' },
  },
  blue: {
    light: { background: '#f2f5fa', primary: '#2563eb' },
    dark: { background: '#161c26', primary: '#60a5fa' },
  },
  green: {
    light: { background: '#f2f7f2', primary: '#2f7d4f' },
    dark: { background: '#17201b', primary: '#6cc08b' },
  },
  vscode: {
    light: { background: '#ffffff', primary: '#007acc' },
    dark: { background: '#1e1e1e', primary: '#0e639c' },
  },
};
/** The visual density used by the interface's shared spacing and type tokens. */
export const UI_DENSITIES = ['compact', 'comfortable'] as const;
export type UiDensity = (typeof UI_DENSITIES)[number];
export const UI_DENSITY_SCALE: Record<UiDensity, number> = {
  compact: 0.9,
  comfortable: 1.1,
};
export const UI_DENSITY_LINE_SCALE: Record<UiDensity, number> = {
  compact: 0.96,
  comfortable: 1.04,
};
export const UI_FONT_SIZE_DEFAULT = 14;
export const UI_FONT_SIZE_MIN = 10;
export const UI_FONT_SIZE_MAX = 24;
export const CONTENT_FONT_SIZE_DEFAULT = 14;
export const CONTENT_FONT_SIZE_MIN = 10;
export const CONTENT_FONT_SIZE_MAX = 32;
/**
 * How the model's shell commands keep their folder. `session` runs them in one shell that stays
 * alive, so a `cd` or an `export` carries over to the next command (the way Claude Code behaves);
 * `command` gives each command its own process, started in the session folder or in the
 * `workdir` it asked for.
 */
export const SHELL_SESSION_MODES = ['session', 'command'] as const;
export type ShellSessionMode = (typeof SHELL_SESSION_MODES)[number];

/** How a connector's tools reach the model (pi's `exposure`): only through `codemode` scripts, loaded by `tool_search`, declared directly, or not at all. */
export const MCP_EXPOSURES = ['codemode', 'deferred', 'direct', 'hidden'] as const;
export type McpExposure = (typeof MCP_EXPOSURES)[number];
export const DEFAULT_MCP_EXPOSURE: McpExposure = 'codemode';
/** MCP protocol revision to speak: auto detects it, `2026-07-28` skips the initialize handshake. */
export const MCP_PROTOCOLS = ['auto', '2026-07-28'] as const;
export type McpProtocol = (typeof MCP_PROTOCOLS)[number];
/** How the next-message prediction picks its model. */
export type SuggestionModelMode = 'auto' | 'session' | 'fixed';
/** Default and maximum conversation depth of a prediction (number of messages). */
/** Which model writes the Work welcome screen's ideas: the latest session's own, the cheap one, or one the user picked. */
export type WorkIdeasModelMode = 'session' | 'auto' | 'fixed';
export const SUGGESTION_DEFAULT_CONTEXT = 6;
export const SUGGESTION_MAX_CONTEXT = 50;
/** Terminal lines captured when a terminal tab is attached to a message with @; the most the setting allows. */
export const AUTO_REVIEW_DEFAULT_TIMEOUT = 60;
export const AUTO_REVIEW_MIN_TIMEOUT = 3;
export const AUTO_REVIEW_MAX_TIMEOUT = 120;
export const TERMINAL_DEFAULT_LINES = 50;
export const TERMINAL_MAX_LINES = 500;
export interface Settings {
  shortcuts: ShortcutOverrides;
  theme: ThemeSetting | null;
  palette: Palette;
  density: UiDensity;
  /** Interface (chrome) font size in pixels. */
  fontSize: number;
  /** Conversation content font size in pixels. */
  contentFontSize: number;
  /** Font family for the interface and for code/terminal (a name or a CSS list); null uses the system fonts. */
  uiFont: string | null;
  codeFont: string | null;
  /** UI language; "system" follows the OS and falls back to English. */
  language: LanguageSetting;
  notify: boolean;
  /** Play short synthesized sounds, except for the moments listed in `soundOff` (so a new moment is on by default). */
  sound: boolean;
  soundOff: SoundEvent[];
  /** Where ordinary web links clicked in a conversation open. */
  sessionLinkBrowser: 'built-in' | 'system';
  /** Draw ```mermaid blocks in replies as diagrams; off shows them as plain code. */
  renderMermaid: boolean;
  /** After an eligible user turn settles, show a predicted next message in the composer. */
  suggestions: boolean;
  /** auto: cheapest model of the session's provider; session: its own model; fixed: `suggestionModelId`. */
  suggestionModel: SuggestionModelMode;
  /** provider/model id used by `suggestionModel: 'fixed'`; unavailable ids fall back to auto. */
  suggestionModelId: string | null;
  /** User/assistant messages sent with a prediction (tool output is never included). */
  suggestionContext: number;
  /** Send the whole conversation instead of the last `suggestionContext` messages. */
  suggestionFullContext: boolean;
  /** Work welcome screen: draw the "Ideas for you" from the recent Work sessions; off hides the block. */
  workIdeas: boolean;
  /** session: the model of the latest Work session; auto: cheapest model of its provider; fixed: `workIdeasModelId`. */
  workIdeasModel: WorkIdeasModelMode;
  /** provider/model id used by `workIdeasModel: 'fixed'`; unavailable ids fall back to auto. */
  workIdeasModelId: string | null;
  /** Give working sessions request-time hints about other sessions in the same project. */
  sessionPeerHints: boolean;
  /** Auto mode: a model reviews each call that no rule settles before it runs; off runs such calls unreviewed. */
  autoReview: boolean;
  /** `provider/model` the review asks; null follows the session's own model. */
  autoReviewModel: string | null;
  /** Seconds the review may take before the user is asked instead. */
  autoReviewTimeout: number;
  /**
   * `provider/model` keys the model switchers leave out. A display preference only: the models stay
   * configured and keep working for sessions that already use them.
   */
  hiddenModels: string[];
  defaultMode: SessionKind;
  sidebarCollapsed: boolean;
  /** Whether task checklists are expanded across sessions and windows. */
  todosExpanded: boolean;
  prBar: PrBarSettings;
  /** Root folder for Code-session git worktrees; null/empty uses `<dataDir>/.worktree`. */
  worktreeDir: string | null;
  /** The composer pet: shown or not, and which skin (see PET_SKINS in the renderer). */
  pet: boolean;
  petSkin: string;
  /** Executable the terminal panel starts (a `TerminalShell.file`); null picks the system default. */
  terminalShell: string | null;
  /** How many lines of a terminal tab an @ mention captures. */
  terminalContextLines: number;
  /** Minutes of inactivity after which a session's context is rebuilt from a handoff card; 0 turns it off. */
  idleResetMinutes: number;
  /** Minutes per `provider/model`, overriding both the catalog's cache lifetime and `idleResetMinutes`; 0 turns it off for that model. */
  idleResetModels: Record<string, number>;
  /** Shared shell for the model's commands, or one process per command (see `SHELL_SESSION_MODES`). */
  shellSession: ShellSessionMode;
  /** Speech recognition model used by Minutes (Settings → Local models). */
  speechModel: SpeechModelId;
  /** OpenAI-compatible local transcription service configured for the custom speech model. */
  customSpeech: CustomSpeechConfig;
  /** Which management tools the model gets (`pidesk_schedule_*`, `pidesk_customize_*`, `pidesk_settings_*`, `pidesk_project_manage`); read when a session starts. */
  aiSchedule: boolean;
  aiCustomize: boolean;
  aiSettings: boolean;
  aiProject: boolean;
  /** Deterministic context compression: automatic triggers, checkpoint density and pruning. */
  contextCompression: ContextCompressionSettings;
}
export interface SettingsPayload extends Settings {
  resolvedTheme: 'light' | 'dark';
  /** `language` with "system" resolved against the OS. */
  locale: Locale;
  /** The user's own pet skins (the built-in ones live in `@shared/pets`). */
  pets: PetDef[];
}

/** Options for one next-message prediction request. */
export interface SuggestionOptions {
  model: SuggestionModelMode;
  /** provider/model id used when `model` is 'fixed'. */
  modelId?: string | null;
  /** User/assistant messages to include; defaults to 'all' for the whole conversation. */
  context?: number | 'all';
}
export interface AppInfo {
  platform: string;
  version: string;
  demo: boolean;
  /** Pi-studio's own data folder (`~/.pi-desktop` unless `PI_DESKTOP_HOME` is set). */
  dataDir: string;
  /** pi's config directory (auth.json, models.json, extensions): shared with the pi CLI, never relocated. */
  agentDir: string;
  /** Pi-studio's own extensions folder (`<dataDir>/extensions`). */
  extensionsDir: string;
  /** Fallback worktree root when `settings.worktreeDir` is unset (`<dataDir>/.worktree`). */
  defaultWorktreeDir: string;
  versions: { electron?: string; chrome?: string; node?: string; pi?: string };
}
export interface BootPayload {
  settings: SettingsPayload;
  /** First-paint colors, so the splash does not flash the default accent before the CSS arrives. */
  theme?: { dark: boolean; palette: Palette; background: string; primary: string };
  info: Pick<AppInfo, 'platform' | 'version' | 'demo' | 'agentDir'>;
  /** The remote host this window is driving, if any (the whole app switches, so it is known at boot). */
  remote: RemoteActive | null;
}
export type OpenTarget =
  | 'vscode'
  | 'vscode-insiders'
  | 'cursor'
  | 'windsurf'
  | 'trae'
  | 'antigravity'
  | 'vscodium'
  | 'zed'
  | 'sublime'
  | 'idea'
  | 'webstorm'
  | 'pycharm'
  | 'goland'
  | 'rustrover'
  | 'clion'
  | 'phpstorm'
  | 'terminal'
  | 'folder';
/** A shell the terminal panel can start. */
export interface TerminalShell {
  file: string;
  label: string;
}
/** One terminal tab of a session. */
export interface TerminalInfo {
  id: string;
  title: string;
}
/** What attaching to a terminal returns: the output so far, to repaint a fresh view. */
export interface TerminalAttach {
  backlog: string;
  exited: boolean;
}
/** A side chat that lives in its own window. */
export function sideWindowKey(sessionId: string, chatId: string) {
  return `${sessionId}:${chatId}`;
}

export interface SideWindow {
  sessionId: string;
  chatId: string;
  pinned: boolean;
}
/** An "Open in" choice; `icon` is the installed app's own icon as a data URL, when it could be read. */
export interface OpenTargetEntry {
  id: OpenTarget;
  icon?: string;
}

// ------------------------------------------------------------ the renderer API

export interface Api {
  'app:info'(): AppInfo;
  'window:control'(target: WindowTarget, action: WindowControlAction): void;
  'app:notify'(n: { title: string; body: string; sessionId?: string }): void;
  'app:openExternal'(url: string): void;
  /** Ask GitHub for the releases; `available` is set when one is newer than this app. */
  'update:check'(): UpdateCheck;
  /** Download the newest installer and start it (Windows quits the app for it); progress arrives as `update:progress`. */
  'update:install'(): void;
  'app:revealPath'(target: string, reveal?: boolean): void;
  /** Open a local path named in a reply: its folder, or the system's open-with dialog. */
  'app:openLocalPath'(path: string, mode: 'folder' | 'with'): void;
  /** Native folder picker (the only way the renderer can name an arbitrary folder). */
  'app:pickFolder'(title?: string): string | null;
  /** Native file picker for knowledge-base sources; empty when cancelled. */
  'app:pickFiles'(title?: string): string[];

  'settings:open'(section?: string): void;
  'settings:get'(): SettingsPayload;
  'settings:set'(
    patch: Partial<Omit<Settings, 'prBar' | 'contextCompression'>> & {
      prBar?: Partial<PrBarSettings>;
      contextCompression?: Partial<ContextCompressionSettings>;
    },
  ): SettingsPayload;
  /** Add or replace a custom pet skin; throws a readable message when the definition is invalid. */
  'pets:save'(pet: unknown): SettingsPayload;
  'pets:remove'(id: string): SettingsPayload;
  /** Native image picker for a persona cover; a resized PNG data URL, or null when cancelled. */
  'personas:pickCover'(): { dataUrl: string } | null;
  'settings:close'(): void;
  /** Show a rendered diagram (SVG markup) in its own pan/zoom window. */
  'diagram:open'(svg: string): void;
  /** The SVG a diagram window was opened with, looked up by the token in its URL. */
  'diagram:get'(token: string): string | null;
  /** Opens a saved artifact in its own preview window (local files, so only for the machine this app runs on). */
  'browser-task:select'(sid: string | null): void;
  'browser-task:state'(sid: string): BrowserTaskView | null;
  'browser-task:decide'(sid: string, id: string, decision: BrowserTaskDecision): void;
  'browser-task:visible'(sid: string, id: string, visible: boolean): void;
  'artifacts:preview'(id: string): void;
  /** A screenshot of the artifact's page as a data URL (made once per version), or null when it cannot be rendered here. */
  'artifacts:thumbnail'(id: string): string | null;

  'projects:list'(): Project[];
  'projects:add'(): AddProjectResult;
  /** After `projects:add` found a worktree: add its repository and use it as a session, or add the folder as its own project. */
  'projects:adoptWorktree'(choice: 'session' | 'project'): { project: Project; adopt: WorktreeInfo | null } | null;
  'projects:remove'(path: string): Project[];
  /** Add a project by path: the way to name a folder on a remote machine, where no native picker exists. */
  'projects:addPath'(path: string): Project;
  'work:codePolicy'(policy?: CodeProjectPolicy): CodeProjectPolicy;
  'work:resolveCode'(code: string, folder?: string): CodeProjectResolution;
  'work:folders'(): WorkProject[];
  'work:addFolder'(): WorkProject | null;
  'work:useFolder'(path: string): WorkProject | null;
  'work:removeFolder'(path: string): WorkProject[];
  'work:addPath'(path: string): WorkProject;
  /** Change a Work project's description, instructions, links or memory; returns the whole list. */
  'work:update'(path: string, patch: WorkProjectPatch): WorkProject[];
  /** Folders of the host being driven (the machine itself, or a remote one). */
  'remote:browse'(dir?: string): RemoteListing;

  // ---- remote access
  'remote:list'(): { connections: RemoteConnectionInfo[]; active: RemoteActive | null };
  'remote:save'(draft: RemoteConnectionDraft): RemoteConnectionInfo[];
  'remote:remove'(id: string): RemoteConnectionInfo[];
  /** Switch every window to the remote's sessions; resolves once it answered. */
  'remote:connect'(id: string): RemoteActive;
  /** Back to this machine's own sessions. */
  'remote:disconnect'(): void;
  'remote:serveGet'(): RemoteServeState;
  'remote:serveSet'(patch: Partial<RemoteServeSettings>): RemoteServeState;
  'remote:serveRotate'(): RemoteServeState;

  'attachments:import'(sources: AttachmentSource[]): AttachmentImportResult;
  'attachments:pick'(): AttachmentImportResult;
  'attachments:clipboard'(): ClipboardImportResult;

  /** Editors found on this machine, plus the terminal and file manager. */
  /** Open (or focus) the side chat of a session in a window of its own. */
  'side:pop'(sessionId: string, chatId: string): void;
  /** Keep a popped-out side chat above other windows. */
  'side:pin'(sessionId: string, chatId: string, pinned: boolean): void;
  /** Close the side chat window; the chat goes back into its session. */
  'side:dock'(sessionId: string, chatId: string): void;
  'side:windows'(): SideWindow[];
  'app:openTargets'(): OpenTargetEntry[];
  /** Shells found on this machine, for the terminal setting. */
  'terminal:shells'(): TerminalShell[];
  'terminal:list'(sessionId: string): TerminalInfo[];
  /** Start a shell in the session folder. */
  'terminal:create'(sessionId: string): TerminalInfo;
  'terminal:attach'(id: string): TerminalAttach;
  /** The tab's output as plain text: its last `lines` lines. */
  'terminal:text'(id: string, lines: number): string;
  'terminal:write'(id: string, data: string): void;
  'terminal:resize'(id: string, cols: number, rows: number): void;
  'terminal:close'(id: string): void;
  'sessions:openIn'(id: string, target: OpenTarget, rel?: string): void;
  'sessions:openPath'(id: string, rel: string, reveal: boolean): void;
  /** Bring the main window forward and open a session there (e.g. one just imported from Settings). */
  'sessions:focus'(id: string): void;

  // ---- forwarded to the agent host
  'sessions:list'(): SessionSummary[];
  'sessions:fromPr'(
    url: string,
    projects: string[],
    parent: string | null,
    prefs: FromPrOptions,
    requestId: string,
  ): FromPrResult;
  'sessions:create'(opts: CreateSessionOptions): SessionMeta;
  'sessions:open'(id: string): OpenSessionResult;
  /** The session as the host holds it now, without its transcript; null when the host holds nothing more than its meta. */
  'sessions:state'(id: string): SessionState | null;
  'sessions:prompt'(
    id: string,
    payload: PromptSubmission,
    behavior: StreamingBehavior,
    defaults?: WorkspaceDefaults,
  ): { disposition: string };
  /**
   * Run a command in the shell the session's own `bash` commands use (`!command` in the composer), so it
   * starts where they left the shell. Output streams as `bash_execution_update` pi events carrying `id`;
   * pi keeps the result in the conversation, so the next turn sees it.
   */
  'sessions:bash'(id: string, command: string, options: BashRunOptions): BashRunResult;
  'sessions:respond'(id: string, requestId: string, response: UiResponse): void;
  'sessions:setMode'(id: string, mode: PermissionMode): void;
  'sessions:setStyle'(id: string, style: OutputStyle): void;
  'sessions:update'(
    id: string,
    patch: {
      title?: string;
      autoUpdateMetadata?: boolean;
      pinned?: boolean;
      pr?: PrSummary | null;
      personaId?: string | null;
      suggestion?: { key: string; state: 'here' | 'dismissed' };
      prAuto?: { fixCi?: boolean; merge?: boolean; fixDone?: string; mergeDone?: string };
    },
  ): SessionMeta;
  'sessions:archive'(id: string): void;
  'sessions:unarchive'(id: string): SessionMeta;
  'sessions:inspect'(id: string): SessionCleanup;
  'sessions:remove'(id: string): SessionRemoval;
  /** Start a suggested task in a new session of the same project; `key` records the choice on the suggesting session. */
  'sessions:spawn'(fromId: string, task: SpawnTask, key: string, defaults: WorkspaceDefaults): SessionMeta;
  'sessions:abort'(id: string): void;
  'sessions:clearQueue'(id: string): { steering: string[]; followUp: string[] };
  'sessions:newContext'(id: string): void;
  /** Reload skills, prompts, extensions and MCP without replacing the conversation. */
  'sessions:reload'(id: string): void;
  'sessions:compact'(id: string, instructions?: string): { tokensBefore: number; estimatedTokensAfter?: number };
  /** The messages the latest compaction summarized away, so the transcript can show them again. */
  'sessions:compactedHistory'(id: string): AgentMessage[];
  /** The messages an idle rebuild dropped from the context, so the transcript can show them again. */
  'sessions:handoffHistory'(id: string): AgentMessage[];
  'sessions:stats'(id: string): SessionStats | null;
  'sessions:exportHtml'(id: string): { path: string };
  'sessions:clone'(id: string): void;
  'sessions:messageAction'(
    id: string,
    entryId: string,
    action: 'rewind' | 'fork',
  ): { session: OpenSessionResult; draft: DecodedUserContent };
  'sessions:setModel'(id: string, model: string): { levels: ThinkingLevel[]; thinking: ThinkingLevel };
  'sessions:setThinking'(id: string, level: ThinkingLevel): void;
  'sessions:setFast'(id: string, model: string, enabled: boolean): void;
  'sessions:commands'(id: string): SlashCommand[];
  /** One tool-less request that guesses the user's next message; null when unavailable. */
  'sessions:suggest'(id: string, options: SuggestionOptions): { text: string } | null;
  /** Ask the side chat (/btw) of a session; returns once the question is queued, and the answer arrives as `side` host events. The session itself is left untouched. */
  'sessions:side'(id: string, chatId: string, input: { text: string; quote?: string }): void;
  'sessions:sideList'(id: string): SideChatSummary[];
  'sessions:sideCreate'(id: string): SideChatSummary;
  'sessions:sideGet'(id: string, chatId: string): SideChat;
  /** Stage (or clear, with null) the passage the next side question is about. */
  'sessions:sideStage'(id: string, chatId: string, quote: string | null): void;
  'sessions:sideAbort'(id: string, chatId: string): void;
  /** Forget the side conversation and start over. */
  'sessions:sideReset'(id: string, chatId: string): void;
  /** Task ideas drawn from the recent Work sessions; null when there is nothing to base them on or no model could answer. */
  'sessions:workIdeas'(): WorkIdea[] | null;
  'sessions:changes'(id: string): ChangeSet;
  'sessions:diff'(id: string, base: DiffBase): DiffComparison;
  /** Compare the session's changes against another branch. */
  'sessions:setBase'(id: string, ref: string): void;
  /** Commits made since the session's base, newest first. */
  'sessions:commits'(id: string): CommitInfo[];
  /** What one of those commits changed. */
  'sessions:commitChanges'(id: string, hash: string): FileChange[];
  /** `hash` picks a commit's change; `base` pins a working-tree comparison to its listing's base. */
  'sessions:changeContent'(id: string, path: string, hash: string | null, base?: string | null): FileContent;
  'sessions:pr'(id: string): PrStatus | null;
  'sessions:prThreads'(id: string): PrThread[];
  /** Post a reply into a review thread on GitHub / GitLab. */
  'sessions:prReply'(id: string, threadId: string, body: string): void;
  'sessions:prResolve'(id: string, threadId: string, resolved: boolean): void;
  'sessions:files'(id: string): string[];
  /** Which of `paths` (relative to the session folder, or absolute) still exist as files. */
  'sessions:existing'(id: string, paths: string[]): string[];
  'sessions:readFile'(id: string, rel: string): string | null;
  'sessions:workspaceFile'(id: string, path: string): WorkspaceFileContent;
  'workspace:localFile'(path: string): WorkspaceFileContent | null;
  /** Which lines of the project's text files contain `query`. */
  'sessions:search'(id: string, query: string, caseSensitive: boolean): SearchResult;
  'sessions:readImage'(id: string, rel: string): { mimeType: string; src: string } | null;
  /** An audio or video file as a data URL; null when it is not one, is outside the session, or is too large. */
  'sessions:readMedia'(id: string, rel: string): { kind: 'audio' | 'video'; mimeType: string; src: string } | null;
  'sessions:context'(id: string): ContextBreakdown | null;
  'sessions:stopTask'(id: string, toolCallId: string): boolean;
  /** Stop every running background task of the session; returns how many were asked to stop. */
  'sessions:stopTasks'(id: string): number;
  'sessions:importable'(projectPath: string): ImportableSession[];
  'git:branch'(dir: string): string | null;
  'git:branches'(dir: string): string[];
  'git:branchBases'(dir: string): BranchInfo[];
  'git:defaultBranch'(dir: string): string | null;
  'git:refresh'(dir: string): boolean;
  'sessions:import'(file: string): SessionMeta;
  /** Let the user pick a DeepSeek chat-history export (`deepseek_data-*.zip`); null when cancelled. */
  'deepseek:pick'(): string | null;
  /** What that archive holds, for the import picker. */
  'deepseek:scan'(zip: string): DeepSeekExportSummary;
  /** Import the chosen conversations as Chat sessions. */
  'deepseek:import'(request: DeepSeekImportRequest): SessionMeta[];
  /** Let the user pick a Cherry Studio backup (.zip) or cherrystudio.sqlite; null when cancelled. */
  'cherry:pick'(): string | null;
  /** What that backup or database holds, for the import picker. */
  'cherry:scan'(path: string): CherryExportSummary;
  /** Import the chosen Cherry Studio conversations as Chat sessions. */
  'cherry:import'(request: CherryImportRequest): SessionMeta[];
  'agents:list'(): AgentCatalog;
  /** Tools worth suggesting in an allowlist: the built-ins plus whatever open sessions have loaded (MCP included). */
  'agents:tools'(): ToolOption[];
  'agents:save'(draft: AgentDraft): AgentCatalog;
  'agents:remove'(name: string): AgentCatalog;
  'customize:list'(project: string | null): CustomizeCatalog;
  /** Effective MCP servers of a project, without loading the rest of the customize catalog. */
  'customize:connectors'(project: string | null): ConnectorInfo[];
  'customize:readFile'(file: string): string;
  'customize:skillSetDisabled'(file: string, disabled: boolean, project: string | null): CustomizeCatalog;
  'customize:skillCreate'(draft: SkillDraft, project: string | null): CustomizeCatalog;
  'customize:promptCreate'(draft: PromptDraft, project: string | null): CustomizeCatalog;
  'customize:promptDelete'(file: string, project: string | null): CustomizeCatalog;
  'customize:claudeImport'(project: string | null): CustomizeCatalog;
  'customize:claudeDismiss'(project: string | null): CustomizeCatalog;
  'customize:connectorSave'(draft: ConnectorDraft, project: string | null): CustomizeCatalog;
  'customize:connectorSetEnabled'(
    name: string,
    scope: 'user' | 'project',
    enabled: boolean,
    project: string | null,
  ): CustomizeCatalog;
  'customize:connectorRemove'(name: string, scope: 'user' | 'project', project: string | null): CustomizeCatalog;
  /** Drop a project override entry so the user-scoped server shows again. */
  'customize:connectorClearOverride'(name: string, project: string | null): CustomizeCatalog;
  /** Copy the skills of a git repository into the personal skills folder (installing again updates them). */
  'customize:skillsFromGit'(repo: string, subdir: string, project: string | null): CustomizeCatalog;
  'customize:skillDelete'(file: string, project: string | null): CustomizeCatalog;
  /** Remove the skills a `customize:skillsFromGit` install of `repo` copied in. */
  'customize:skillsFromGitRemove'(repo: string, project: string | null): CustomizeCatalog;
  'customize:pluginInstall'(source: string, scope: 'user' | 'project', project: string | null): CustomizeCatalog;
  'customize:pluginRemove'(source: string, scope: 'user' | 'project', project: string | null): CustomizeCatalog;
  'customize:pluginUpdate'(source: string | null, project: string | null): CustomizeCatalog;
  'customize:pluginResources'(source: string, scope: 'user' | 'project', project: string | null): PluginResource[];
  'customize:pluginSetResource'(
    source: string,
    scope: 'user' | 'project',
    resource: PluginResource,
    enabled: boolean,
    project: string | null,
  ): CustomizeCatalog;
  /** The desktop plugins of the packages configured for this project (Customize → Plugins). */
  'plugins:list'(project: string | null): DesktopPluginInfo[];
  /** Turn one on or off; turning it on passes the permissions the user just agreed to. */
  'plugins:setEnabled'(
    id: string,
    enabled: boolean,
    granted: PluginPermission[] | null,
    project: string | null,
  ): DesktopPluginInfo[];
  /**
   * A call from a plugin's own page: main checks the plugin is ready and hands it to the agent host,
   * which runs the method the plugin registered. The page cannot name another plugin: the frame that
   * relays it supplies the id.
   */
  'plugin:call'(pluginId: string, method: string, args: unknown[]): JsonValue;
  'activity:get'(): ActivityLog;
  'tasks:list'(): ScheduledTask[];
  'tasks:save'(draft: TaskDraft): ScheduledTask[];
  'tasks:setEnabled'(id: string, enabled: boolean): ScheduledTask[];
  'tasks:remove'(id: string): ScheduledTask[];
  /** Start a run now; resolves with the session it opened. */
  'tasks:run'(id: string): SessionMeta;
  // ---- artifacts
  'artifacts:list'(): ArtifactMeta[];
  /** Saves an HTML file (or a folder with an index.html) of the session as a new artifact. */
  'artifacts:fromFile'(sessionId: string, rel: string): ArtifactMeta;
  /** Deletes the artifact; the uploaded copy is taken down first when `unpublish` is set. */
  'artifacts:remove'(id: string, unpublish: boolean): ArtifactMeta[];
  /** Uploads the current version to the user's bucket; fails with a readable message while none is set up. */
  'artifacts:publish'(id: string): ArtifactMeta;
  'artifacts:unpublish'(id: string): ArtifactMeta;
  // ---- object storage (the user's S3-compatible bucket)
  'storage:get'(): ObjectStorageInfo;
  'storage:save'(draft: ObjectStorageDraft): ObjectStorageInfo;
  /** Checks the connection; with a draft it tests the unsaved form values. */
  'storage:test'(draft?: ObjectStorageDraft): void;
  // ---- web search (the model's search engines and the user's API keys)
  'web:get'(): WebSearchInfo;
  'web:save'(draft: WebSearchDraft): WebSearchInfo;
  /** One test search with the saved key, or with `key` when the form holds an unsaved one. */
  'web:test'(engine: SearchEngine, key?: string): void;
  // ---- the user's own profile (Settings → About you, added to every turn's prompt)
  'user:get'(): string;
  'user:save'(text: string): string;
  // ---- model request log (what was sent to the vendors, how much it used)
  'requests:getSettings'(): RequestHookSettings;
  'requests:saveSettings'(draft: Partial<RequestHookSettings>): RequestHookSettings;
  'requests:list'(query: RequestQuery): RequestRecord[];
  /** What the requests of the last days used, in buckets and series (see `UsageSummary`). */
  'requests:summary'(query: UsageQuery): UsageSummary;
  /** What the vendor would get for `text` under `settings` (the saved ones when omitted). Nothing is kept. */
  'requests:preview'(text: string, settings?: RedactSettings): RedactPreview;
  'models:list'(): { models: ModelInfo[]; defaultModel: string | null };
  'models:levels'(model: string | null): ThinkingLevel[];
  // ---- model management (pi's auth.json + models.json, shared with the CLI)
  'models:catalog'(): ModelCatalogInfo;
  /** Resolves once the credential is saved; progress arrives as auth_* host events. */
  'models:login'(provider: string, authType: AuthType, name?: string): void;
  'models:loginRespond'(loginId: string, requestId: string, value: string): void;
  'models:loginCancel'(loginId: string): void;
  'models:logout'(provider: string): void;
  'models:endpointSave'(draft: EndpointDraft): ModelCatalogInfo;
  'models:endpointRemove'(id: string): ModelCatalogInfo;
  'models:endpointDiscover'(draft: EndpointDraft): EndpointDiscovery;
  /** A provider's models and base URL, so Settings can restrict a built-in provider to a subset. */
  'models:providerModels'(provider: string): ProviderModels;
  /** Reload models.json and refresh pi's catalogs + the models.dev metadata cache. */
  'models:refresh'(): ModelCatalogInfo;
  /** IM channels that drive sessions from a chat app (Telegram today). */
  'channels:state'(): ChannelsState;
  'channels:save'(config: ChannelsConfig): ChannelsState;
  /** WeChat ClawBot binds by scanning: ask for a QR, then poll until it is confirmed. */
  'channels:weixinQr'(): Promise<WeixinLogin>;
  'channels:weixinPoll'(qrcode: string): Promise<WeixinStatus>;

  /** Persona cards, stored with the sessions so a remote host serves its own set. */
  'personas:list'(): PersonaCard[];
  'personas:save'(draft: PersonaDraft): PersonaCard;
  'personas:remove'(id: string): void;
  /** Persona teams: named groups with a lead persona that can lend its members to subagents. */
  'personas:teams'(): PersonaTeam[];
  'personas:saveTeam'(draft: PersonaTeamDraft): PersonaTeam;
  'personas:removeTeam'(id: string): void;

  // ---- knowledge bases (local files and folders the model may search)
  'knowledge:list'(): KnowledgeBase[];
  'knowledge:detail'(id: string): KnowledgeBaseDetail;
  /** One directory of the base's imported files ('' is the root). */
  'knowledge:browse'(id: string, path: string): KnowledgeDirectory;
  'knowledge:create'(draft: KnowledgeDraft): KnowledgeBase;
  'knowledge:update'(id: string, patch: KnowledgePatch): KnowledgeBase;
  /** Add files or folders; the same path is never added twice. */
  'knowledge:addSources'(id: string, imports: KnowledgeImport[]): KnowledgeBase;
  'knowledge:removeSource'(id: string, path: string): KnowledgeBase;
  /** Stop indexing one file, keeping the folder source that contains it. */
  'knowledge:removeFile'(id: string, path: string): KnowledgeBase;
  'knowledge:remove'(id: string): void;
  /** Starts a background rebuild; progress arrives as `knowledge` host events. */
  'knowledge:index'(id: string, force?: boolean): void;
  'knowledge:cancelIndex'(id: string): void;
  'knowledge:modelStatus'(): KnowledgeModelStatus;
  /** Starts the shared model download; progress arrives as `knowledge` host events. */
  'knowledge:downloadModel'(): void;
  /** Retrieve passages from the selected bases (the page's search test and the host tools). */
  'knowledge:search'(request: KnowledgeSearchRequest): KnowledgeHit[];
  /** Stop a page's search; the embedding worker cancels what it is doing for it. */
  'knowledge:cancelSearch'(searchId: string): void;
  /** Attach (or clear) the knowledge bases this conversation may search. */
  'sessions:setKnowledge'(id: string, ids: string[]): SessionMeta;

  // ---- local models (downloaded on first use; managed from Settings → Local models)
  'localModels:status'(speechModel?: SpeechModelId): LocalModelStatus[];
  'localModels:download'(id: LocalModelId, speechModel?: SpeechModelId): void;
  'localModels:delete'(id: LocalModelId, speechModel?: SpeechModelId): void;

  // ---- meeting minutes: recording, live transcription and saved audio
  'minutes:list'(): MinutesRecording[];
  'minutes:start'(speechModel?: SpeechModelId, customConfig?: CustomSpeechConfig): MinutesRecording;
  'minutes:audio'(id: string, pcm: string): void;
  'minutes:pause'(id: string): MinutesRecording;
  'minutes:resume'(id: string): MinutesRecording;
  'minutes:stop'(id: string): MinutesRecording;
  'minutes:rename'(id: string, title: string): MinutesRecording;
  'minutes:delete'(id: string): void;
  'minutes:updateText'(id: string, text: string): MinutesRecording;
  'minutes:summarize'(id: string, model?: string | null): MinutesRecording;
  'minutes:reveal'(id: string): void;

  /** Cover image of a card as a data URL, or null when it has none. */
  'personas:cover'(id: string): string | null;
}

export type WorkspaceFileContent =
  | { text: string | null }
  | { image: string | null }
  | { media: { kind: 'audio' | 'video'; src: string } | null };

export type ApiChannel = keyof Api;
export type ApiArgs<K extends ApiChannel> = Parameters<Api[K]>;
export type ApiResult<K extends ApiChannel> = Awaited<ReturnType<Api[K]>>;

export const WINDOW_TARGETS = ['main', 'settings'] as const;
export type WindowTarget = (typeof WINDOW_TARGETS)[number];
export const WINDOW_CONTROL_ACTIONS = ['minimize', 'maximize', 'close'] as const;
export type WindowControlAction = (typeof WINDOW_CONTROL_ACTIONS)[number];

/** Calls the agent host serves; main forwards these without looking at them. */
export const HOST_CHANNELS = [
  'sessions:list',
  'sessions:create',
  'sessions:fromPr',
  'sessions:open',
  'sessions:state',
  'sessions:prompt',
  'sessions:bash',
  'sessions:respond',
  'sessions:setMode',
  'sessions:setStyle',
  'sessions:update',
  'sessions:archive',
  'sessions:unarchive',
  'sessions:inspect',
  'sessions:remove',
  'sessions:spawn',
  'sessions:abort',
  'sessions:clearQueue',
  'sessions:newContext',
  'sessions:reload',
  'sessions:compact',
  'sessions:compactedHistory',
  'sessions:handoffHistory',
  'sessions:stats',
  'sessions:exportHtml',
  'sessions:clone',
  'sessions:messageAction',
  'sessions:setModel',
  'sessions:setThinking',
  'sessions:setFast',
  'sessions:commands',
  'sessions:suggest',
  'sessions:side',
  'sessions:sideList',
  'sessions:sideCreate',
  'sessions:sideGet',
  'sessions:sideStage',
  'sessions:sideAbort',
  'sessions:sideReset',
  'sessions:workIdeas',
  'sessions:changes',
  'sessions:diff',
  'sessions:setBase',
  'sessions:commits',
  'sessions:commitChanges',
  'sessions:changeContent',
  'sessions:pr',
  'sessions:prThreads',
  'sessions:prReply',
  'sessions:prResolve',
  'sessions:files',
  'sessions:existing',
  'sessions:readFile',
  'sessions:workspaceFile',
  'sessions:search',
  'sessions:readImage',
  'sessions:readMedia',
  'sessions:context',
  'sessions:stopTask',
  'sessions:stopTasks',
  'sessions:importable',
  'sessions:import',
  'deepseek:scan',
  'deepseek:import',
  'cherry:scan',
  'cherry:import',
  'git:branch',
  'git:branches',
  'git:branchBases',
  'git:defaultBranch',
  'git:refresh',
  'agents:list',
  'agents:tools',
  'agents:save',
  'agents:remove',
  'customize:list',
  'customize:connectors',
  'customize:readFile',
  'customize:skillSetDisabled',
  'customize:skillCreate',
  'customize:promptCreate',
  'customize:promptDelete',
  'customize:claudeImport',
  'customize:claudeDismiss',
  'customize:connectorSave',
  'customize:connectorSetEnabled',
  'customize:connectorRemove',
  'customize:connectorClearOverride',
  'customize:skillsFromGit',
  'customize:skillDelete',
  'customize:skillsFromGitRemove',
  'customize:pluginInstall',
  'customize:pluginRemove',
  'customize:pluginUpdate',
  'customize:pluginResources',
  'customize:pluginSetResource',
  'plugins:list',
  'plugins:setEnabled',
  'activity:get',
  'tasks:list',
  'tasks:save',
  'tasks:setEnabled',
  'tasks:remove',
  'tasks:run',
  'artifacts:list',
  'artifacts:fromFile',
  'artifacts:remove',
  'artifacts:publish',
  'artifacts:unpublish',
  'storage:get',
  'storage:save',
  'storage:test',
  'web:get',
  'web:save',
  'web:test',
  'user:get',
  'user:save',
  'requests:getSettings',
  'requests:saveSettings',
  'requests:list',
  'requests:summary',
  'requests:preview',
  'models:list',
  'models:levels',
  'models:catalog',
  'models:login',
  'models:loginRespond',
  'models:loginCancel',
  'models:logout',
  'models:endpointSave',
  'models:endpointRemove',
  'models:endpointDiscover',
  'models:providerModels',
  'models:refresh',
  'channels:state',
  'channels:save',
  'channels:weixinQr',
  'channels:weixinPoll',
  'personas:list',
  'personas:save',
  'personas:remove',
  'personas:teams',
  'personas:saveTeam',
  'personas:removeTeam',
  'knowledge:list',
  'knowledge:detail',
  'knowledge:browse',
  'knowledge:create',
  'knowledge:update',
  'knowledge:addSources',
  'knowledge:removeSource',
  'knowledge:removeFile',
  'knowledge:remove',
  'knowledge:index',
  'knowledge:cancelIndex',
  'knowledge:modelStatus',
  'knowledge:downloadModel',
  'knowledge:search',
  'knowledge:cancelSearch',
  'sessions:setKnowledge',
  'localModels:status',
  'localModels:download',
  'localModels:delete',
  'minutes:list',
  'minutes:start',
  'minutes:audio',
  'minutes:pause',
  'minutes:resume',
  'minutes:stop',
  'minutes:rename',
  'minutes:delete',
  'minutes:updateText',
  'minutes:summarize',
  'personas:cover',
] as const satisfies readonly ApiChannel[];

export const MAIN_CHANNELS = [
  'app:info',
  'window:control',
  'app:notify',
  'app:openExternal',
  'update:check',
  'update:install',
  'app:revealPath',
  'app:openLocalPath',
  'minutes:reveal',
  'app:pickFolder',
  'app:pickFiles',
  'settings:open',
  'settings:get',
  'settings:set',
  'sessions:focus',
  'pets:save',
  'pets:remove',
  'personas:pickCover',
  'settings:close',
  'diagram:open',
  'diagram:get',
  'browser-task:select',
  'browser-task:state',
  'browser-task:decide',
  'browser-task:visible',
  'artifacts:preview',
  'artifacts:thumbnail',
  'projects:list',
  'projects:add',
  'projects:adoptWorktree',
  'projects:remove',
  'projects:addPath',
  'work:folders',
  'work:codePolicy',
  'work:resolveCode',
  'work:addFolder',
  'work:useFolder',
  'work:removeFolder',
  'work:addPath',
  'work:update',
  'remote:browse',
  'remote:list',
  'remote:save',
  'remote:remove',
  'remote:connect',
  'remote:disconnect',
  'remote:serveGet',
  'remote:serveSet',
  'remote:serveRotate',
  'attachments:import',
  'attachments:pick',
  'attachments:clipboard',
  'deepseek:pick',
  'cherry:pick',
  'app:openTargets',
  'terminal:shells',
  'terminal:list',
  'terminal:create',
  'terminal:attach',
  'terminal:text',
  'terminal:write',
  'terminal:resize',
  'terminal:close',
  'sessions:openIn',
  'sessions:openPath',
  'workspace:localFile',
  'side:pop',
  'side:pin',
  'side:dock',
  'side:windows',
  'plugin:call',
] as const satisfies readonly ApiChannel[];

export const API_CHANNELS: readonly ApiChannel[] = [...MAIN_CHANNELS, ...HOST_CHANNELS];

/** Push channels from main to every window. */
export interface PushEvents {
  'host:event': HostEvent;
  'settings:changed': SettingsPayload;
  'settings:section': string;
  /** A preview page requested a new tab, usually through target=_blank or window.open. */
  'preview:open': {
    partition: string;
    url: string;
    disposition: 'default' | 'foreground-tab' | 'background-tab' | 'new-window' | 'other';
  };
  /** A click in a workspace webview should focus its embedded frame. */
  'workspace-web:focus': string;
  /** A notification was clicked: bring this session to the front. */
  'session:focus': string;
  /** A side chat window opened, closed or was pinned; `open: false` means it is gone, and `docked` that it went back inside its session. */
  'side:window': SideWindow & { open: boolean; docked?: boolean };
  'terminal:data': { id: string; data: string };
  'terminal:exit': { id: string; code: number };
  'update:progress': UpdateProgress;
}
export type PushChannel = keyof PushEvents;
export const PUSH_CHANNELS: readonly PushChannel[] = [
  'host:event',
  'settings:changed',
  'settings:section',
  'preview:open',
  'workspace-web:focus',
  'session:focus',
  'side:window',
  'terminal:data',
  'terminal:exit',
  'update:progress',
];

// ------------------------------------------------------------ main ⇄ host messages

/** Calls only main makes (configuration and internal lookups). */
export interface HostInternal {
  'host:init'(opts: HostInitOptions): void;
  /** The UI language changed: texts the host writes (errors, prompts) follow it. */
  'host:locale'(locale: Locale): void;
  'host:prBarChanged'(): void;
  'host:compactionSettingsChanged'(): void;
  'host:cancelLogins'(): void;
  'host:meta'(id: string): SessionMeta;
  /** Resolve a session file for main-process opening, including an exact session output path. */
  'host:sessionPath'(id: string, rel: string): string;
  'host:importAttachments'(sources: AttachmentSource[]): AttachmentImportResult;
  /** A file-moving call of a remote client (see `REMOTE_TRANSFER_METHODS`). */
  'host:transfer'(method: RemoteTransferMethod, args: unknown[]): RemoteTransferResult;
  'host:workspace'(method: RemoteWorkspaceMethod, args: unknown[]): unknown;
  'host:worktree'(dir: string): WorktreeInfo | null;
  /**
   * A call from one of a plugin's pages: `method` is one the plugin's host entry registered, or a
   * reserved `#storage.*` one. Only main makes this call, and only for a plugin that is ready.
   */
  'host:pluginCall'(plugin: DesktopPluginInfo, method: string, args: unknown[]): Promise<JsonValue>;
  'host:shutdown'(): void;
}
export interface HostInitOptions {
  /** Pi-studio's own data folder (`~/.pi-desktop` unless `PI_DESKTOP_HOME` is set). */
  dataDir: string;
  /** pi's config directory, resolved by the main process so host and UI agree. */
  agentDir: string;
  /** Register the offline demo model; only unpackaged (dev / test) runs set it. */
  demo: boolean;
  /** The language the UI runs in. */
  locale: Locale;
}
export type HostMethod = (typeof HOST_CHANNELS)[number] | keyof HostInternal;

export type MainToHost =
  | { kind: 'call'; id: number; method: HostMethod; args: unknown[] }
  | { kind: 'browser-result'; id: string; ok: true; value: unknown }
  | { kind: 'browser-result'; id: string; ok: false; error: string };
export type HostToMain =
  | { kind: 'browser-command'; id: string; sid: string; command: BrowserTaskCommand }
  | { kind: 'browser-abort'; id: string }
  | { kind: 'result'; id: number; ok: true; value: unknown }
  | { kind: 'result'; id: number; ok: false; error: string }
  | { kind: 'event'; event: HostEvent };
