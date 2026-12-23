// The IM bridge: one bot per channel, one chat bound to one session. A message is either a command
// (see `./commands`) or a prompt for the bound session, creating a new session when none is bound or
// the bound one is archived; the reply is the turn's final answer, not a stream, because these
// channels are for control rather than for watching the agent work.
import {
  CHANNEL_IDS,
  chatAllowed,
  EMPTY_CHANNEL_RUNTIME,
  EMPTY_CHANNELS_CONFIG,
  type ChannelConfig,
  type ChannelId,
  type ChannelRuntime,
  type ChannelsConfig,
  type ChannelsState,
} from '@shared/channels';
import { tr } from '@shared/i18n/runtime';
import type { PresentedFile } from '@shared/presented';
import { projectPathKey } from '@shared/project-path';
import {
  PERMISSION_CHOICES,
  PLAN_CHOICES,
  type AgentMessage,
  type HostEvent,
  type SessionKind,
  type SessionSummary,
  type StreamingBehavior,
  type UiRequest,
  type UiResponse,
} from '@shared/protocol';
import type { SessionHub } from '../hub';
import type { Store } from '../store';
import {
  acceptsFreeAnswer,
  clip,
  DEFAULT_SESSION_LIST_LIMIT,
  displayText,
  formatMcpServers,
  formatPending,
  formatPermissions,
  formatPersonas,
  formatSessions,
  formatWorkplaces,
  helpText,
  interpretPendingReply,
  modeLabel,
  parseCommand,
  resolvePermissionMode,
  resolvePersona,
  usageText,
  type ChatCommand,
  type WorkplaceListing,
} from './commands';
import { QQChannel, parseQQCredentials } from './qq';
import { TelegramChannel } from './telegram';
import { WeixinChannel } from './weixin';

const CONFIG_KEY = 'channels';
const BINDINGS_KEY = 'channelSessions';
/** Per-chat preferences: the folder `/new` runs in, and the card `/new` adopts. */
const WORKPLACES_KEY = 'channelWorkplaces';
const PERSONAS_KEY = 'channelPersonas';
/** Which channel each chat writes from, so a new channel default can replace that chat's `/workspace` choice. */
const CHAT_CHANNELS_KEY = 'channelChats';
/**
 * WeChat ClawBot only accepts a reply within 24 hours of the user's message ("当你发消息后，微信 ClawBot
 * 仅接收 OpenClaw 在 24 小时内的回复"). A later send is dropped rather than bounced at the gateway.
 */
const WEIXIN_REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
const TURN_POLL_MS = 800;
/** How long a prompt may take to show up as a running turn before the bridge stops waiting for it. */
const TURN_START_MS = 8000;
const MAX_REPLY = 3500;
/** Commands that must act while a prompt's turn is still being awaited. */
const IMMEDIATE_COMMANDS = new Set<ChatCommand['kind']>(['answer', 'stop', 'force', 'pending', 'status', 'mcp']);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One stored channel entry with everything a hand-edited or older file may lack filled in. */
function normalizeChannel(channel: Partial<ChannelConfig> | undefined): ChannelConfig {
  return {
    enabled: channel?.enabled === true,
    token: String(channel?.token ?? '').trim(),
    allow: [...new Set((channel?.allow ?? []).map((entry) => String(entry).trim()).filter(Boolean))],
    workplace: channel?.workplace ? String(channel.workplace).trim() || null : null,
  };
}

/** One inbound message, whichever channel produced it. */
export interface Inbound {
  channel?: ChannelId;
  chatId: string;
  text: string;
  from?: string;
  /** The platform message id a passive reply must quote (QQ needs it). */
  msgId?: string;
}

interface ChatQueue {
  tasks: Array<() => Promise<void>>;
}

/** What the service needs from a channel: send a message, and stop. */
interface ChannelAdapter {
  send(chatId: string, text: string, replyTo?: string): Promise<void>;
  /** Upload and send a local file; channels without file support leave this out. */
  sendFile?(chatId: string, filePath: string, replyTo?: string): Promise<void>;
  stop(): Promise<void>;
}

/** The plain text of one assistant message. */
export function textOf(message: AgentMessage): string {
  const { content } = message;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content))
    return content
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('\n')
      .trim();
  return '';
}

/** The text of the last finished assistant turn, which is what a chat app wants back. */
export function lastAssistantText(messages: readonly AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'assistant') continue;
    return textOf(message);
  }
  return '';
}

export class ChannelService {
  private config: ChannelsConfig = EMPTY_CHANNELS_CONFIG;
  private runtime: Record<ChannelId, ChannelRuntime> = EMPTY_CHANNEL_RUNTIME;
  private adapters = new Map<ChannelId, ChannelAdapter>();
  private bindings: Record<string, string> = {};
  private chatWorkplaces: Record<string, string> = {};
  private chatPersonas: Record<string, string> = {};
  private chatChannels: Record<string, ChannelId> = {};
  /** The ids behind the last numbered `/sessionlist` and `/personalist` per chat, so a number selects what was shown. */
  private readonly lastSessionLists = new Map<string, string[]>();
  private readonly lastPersonaLists = new Map<string, string[]>();
  private readonly lastMcpLists = new Map<string, string[]>();
  /** One inbound at a time per chat: two prompts racing would both wait on the same turn. */
  private readonly queues = new Map<string, ChatQueue>();
  /** The last finished assistant text per session, taken from the event stream (the transcript's source). */
  private readonly answers = new Map<string, string>();
  /** Files the model presented during the current turn, sent with the reply when it ends. */
  private readonly outputs = new Map<string, PresentedFile[]>();
  /** Turns currently running, and what they are waiting on, both fed by `observe`. */
  private readonly active = new Set<string>();
  /** Sessions a `runPrompt` is still waiting on, so its own reply is not sent twice. */
  private readonly awaiting = new Map<string, number>();
  private readonly waiting = new Map<string, UiRequest[]>();
  /** The platform message id to answer with (QQ passive replies). */
  private readonly chatMessage = new Map<string, string>();
  /** When each chat last spoke: the 24-hour reply window is measured from there. */
  private readonly lastInboundAt = new Map<string, number>();

  constructor(
    private readonly hub: SessionHub,
    private readonly store: Store,
  ) {
    const saved = this.store.get<Partial<ChannelsConfig>>(CONFIG_KEY, {});
    this.config = {
      weixin: normalizeChannel(saved.weixin),
      qq: normalizeChannel(saved.qq),
      telegram: normalizeChannel(saved.telegram),
    };
    this.bindings = this.store.get<Record<string, string>>(BINDINGS_KEY, {});
    this.chatWorkplaces = this.store.get<Record<string, string>>(WORKPLACES_KEY, {});
    this.chatPersonas = this.store.get<Record<string, string>>(PERSONAS_KEY, {});
    this.chatChannels = this.store.get<Record<string, ChannelId>>(CHAT_CHANNELS_KEY, {});
  }

  /** The host's event stream, so a turn's answer is read the same way the window reads it. */
  observe(event: HostEvent) {
    if (event.type === 'status') {
      if (event.status === 'running') {
        this.active.add(event.sessionId);
        // A turn the bridge is not waiting on (a background task woke the session) keeps its own answer.
        if (!this.awaiting.has(event.sessionId)) {
          this.answers.delete(event.sessionId);
          this.outputs.delete(event.sessionId);
        }
      } else {
        const wasActive = this.active.delete(event.sessionId);
        if (wasActive && !this.awaiting.has(event.sessionId)) void this.replyToBoundChats(event.sessionId);
      }
      return;
    }
    // A turn parked on a request keeps running: the chat is told and can answer with a number or text.
    if (event.type === 'ui_request') {
      const list = this.waiting.get(event.sessionId) ?? [];
      list.push(event.request);
      this.waiting.set(event.sessionId, list);
      if (!this.awaiting.has(event.sessionId)) {
        for (const chatId of this.boundChats(event.sessionId)) void this.reply(chatId, formatPending([event.request]));
      }
      return;
    }
    if (event.type === 'ui_resolved') {
      const list = this.waiting.get(event.sessionId) ?? [];
      this.waiting.set(
        event.sessionId,
        list.filter((request) => request.id !== event.requestId),
      );
      return;
    }
    if (event.type === 'session_outputs') {
      const files = this.outputs.get(event.sessionId) ?? [];
      const seen = new Set(files.map((file) => file.path));
      for (const file of event.files) {
        if (seen.has(file.path)) continue;
        seen.add(file.path);
        files.push(file);
      }
      this.outputs.set(event.sessionId, files);
      return;
    }
    if (event.type !== 'pi' || event.event?.type !== 'message_end') return;
    const message = event.event.message as AgentMessage | undefined;
    if (!message || message.role !== 'assistant') return;
    const text = textOf(message);
    if (text) this.answers.set(event.sessionId, text);
  }

  state(): ChannelsState {
    return { config: this.config, runtime: this.runtime };
  }

  /** Start whatever the saved configuration asks for; safe to call more than once. */
  async init() {
    await this.apply();
  }

  async shutdown() {
    for (const adapter of this.adapters.values()) await adapter.stop().catch(() => undefined);
    this.adapters.clear();
    for (const id of CHANNEL_IDS) this.setRuntime(id, { ...EMPTY_CHANNEL_RUNTIME[id] });
  }

  /** Store a new configuration and make the connections match it. */
  async save(config: ChannelsConfig): Promise<ChannelsState> {
    const next: ChannelsConfig = {
      weixin: normalizeChannel(config.weixin),
      qq: normalizeChannel(config.qq),
      telegram: normalizeChannel(config.telegram),
    };
    for (const id of CHANNEL_IDS) {
      if (!next[id].enabled) continue;
      if (!next[id].token) throw new Error(tr('im.error.noToken'));
      if (id === 'qq' && !parseQQCredentials(next[id].token)) throw new Error(tr('im.error.qqToken'));
    }
    const previous = this.config;
    this.config = next;
    this.store.set(CONFIG_KEY, this.config);
    // A new channel default replaces the `/workspace` choices its own chats made.
    for (const id of CHANNEL_IDS) {
      if (previous[id].workplace !== next[id].workplace) this.forgetChatWorkplaces(id);
    }
    await this.apply();
    return this.state();
  }

  /** Which session a chat talks to; the most recent one in its workplace until `/session` says otherwise. */
  boundSession(chatId: string): string | undefined {
    const bound = this.bindings[chatId];
    const known = this.hub.list().filter((session) => !session.archived);
    if (bound && known.some((session) => session.id === bound)) return bound;
    const workplace = this.currentWorkplace(chatId);
    const local = workplace
      ? known.filter(
          (session) => session.projectPath && projectPathKey(session.projectPath) === projectPathKey(workplace.path),
        )
      : known;
    const latest = local[0];
    if (latest) this.bind(chatId, latest.id);
    return latest?.id;
  }

  /** Chats whose current binding is this live session. */
  private boundChats(sessionId: string): string[] {
    if (!this.hub.list().some((session) => session.id === sessionId && !session.archived)) return [];
    return Object.keys(this.bindings).filter((chatId) => this.bindings[chatId] === sessionId);
  }

  /** A turn the bridge did not await finished: send its answer to the chat(s) bound to the session. */
  private async replyToBoundChats(sessionId: string) {
    const files = this.takeOutputs(sessionId);
    const chats = this.boundChats(sessionId);
    if (!chats.length) return;
    try {
      const answer = this.answers.get(sessionId) ?? lastAssistantText((await this.hub.open(sessionId)).messages);
      for (const chatId of chats) {
        await this.reply(chatId, answer || tr('im.reply.empty'));
        await this.sendFiles(chatId, files);
      }
    } catch {
      // The session was closed or removed before its answer reached the chat.
    }
  }

  private takeOutputs(sessionId: string): PresentedFile[] {
    const files = this.outputs.get(sessionId) ?? [];
    this.outputs.delete(sessionId);
    return files;
  }

  /** The chat's explicitly bound session, if it still exists and has not been archived. */
  private liveBinding(chatId: string): string | undefined {
    const bound = this.bindings[chatId];
    if (!bound) return undefined;
    return this.hub.list().some((session) => session.id === bound && !session.archived) ? bound : undefined;
  }

  private bind(chatId: string, sessionId: string) {
    this.bindings[chatId] = sessionId;
    this.store.set(BINDINGS_KEY, this.bindings);
  }

  /** Work folders then Code projects, deduplicated by path: the list `/workspace` numbers. */
  private workplaces(): WorkplaceListing[] {
    const seen = new Set<string>();
    const items: WorkplaceListing[] = [];
    const add = (path: string, name: string, kind: SessionKind) => {
      const key = projectPathKey(path);
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ path, name, kind });
    };
    for (const folder of this.hub.projects.workFolders()) add(folder.path, folder.name, 'work');
    for (const project of this.hub.projects.projects()) add(project.path, project.name, 'code');
    return items;
  }

  /** The chat's own `/workspace` choice first, then the channel's default; both must still name a known folder. */
  private currentWorkplace(chatId: string): WorkplaceListing | undefined {
    const channel = this.chatChannels[chatId];
    return (
      this.knownWorkplace(this.chatWorkplaces[chatId]) ??
      (channel ? this.knownWorkplace(this.config[channel].workplace) : undefined)
    );
  }

  private knownWorkplace(path: string | null | undefined): WorkplaceListing | undefined {
    if (!path) return undefined;
    const key = projectPathKey(path);
    return this.workplaces().find((item) => projectPathKey(item.path) === key);
  }

  /** Drop the chat-level choices of one channel, so its configured default takes effect. */
  private forgetChatWorkplaces(channel: ChannelId) {
    const chats = Object.keys(this.chatWorkplaces).filter((chatId) => this.chatChannels[chatId] === channel);
    if (!chats.length) return;
    for (const chatId of chats) delete this.chatWorkplaces[chatId];
    this.store.set(WORKPLACES_KEY, this.chatWorkplaces);
  }

  /** Remember the binding's own project, so `/sessionlist` keeps showing the sessions it belongs with. */
  private rememberWorkplace(chatId: string, path: string | null | undefined) {
    if (!path) return;
    const known = this.workplaces().some((item) => projectPathKey(item.path) === projectPathKey(path));
    if (!known || this.chatWorkplaces[chatId] === path) return;
    this.chatWorkplaces[chatId] = path;
    this.store.set(WORKPLACES_KEY, this.chatWorkplaces);
  }

  private resolveWorkplace(target: string): WorkplaceListing | undefined {
    const items = this.workplaces();
    const byIndex = /^\d+$/.test(target) ? items[Number(target) - 1] : undefined;
    if (byIndex) return byIndex;
    const key = projectPathKey(target);
    const byPath = items.find((item) => projectPathKey(item.path) === key);
    if (byPath) return byPath;
    const needle = target.toLowerCase();
    const byName = items.filter((item) => displayText(item.name).toLowerCase() === needle);
    return byName.length === 1 ? byName[0] : undefined;
  }

  private chatPersona(chatId: string) {
    const id = this.chatPersonas[chatId];
    return id ? this.hub.personas.get(id) : undefined;
  }

  private forgetChatPersona(chatId: string) {
    if (!(chatId in this.chatPersonas)) return;
    delete this.chatPersonas[chatId];
    this.store.set(PERSONAS_KEY, this.chatPersonas);
  }

  /** A session number from the last `/sessionlist`, or an id / unique prefix. */
  private resolveSession(chatId: string, argument: string): SessionSummary | undefined {
    if (!/^\d+$/.test(argument)) return this.findSession(argument);
    const index = Number(argument) - 1;
    const listed = this.lastSessionLists.get(chatId);
    if (listed) {
      const id = listed[index];
      return id ? this.hub.list().find((session) => session.id === id && !session.archived) : undefined;
    }
    // No list was shown in this process yet: fall back to the chat's current workplace.
    const known = this.hub.list().filter((session) => !session.archived);
    const workplace = this.currentWorkplace(chatId);
    const local = workplace
      ? known.filter(
          (session) => session.projectPath && projectPathKey(session.projectPath) === projectPathKey(workplace.path),
        )
      : known;
    return index >= 0 ? local[index] : undefined;
  }

  private async workplaceCommand(chatId: string, target?: string) {
    if (!target) return this.reply(chatId, formatWorkplaces(this.workplaces(), this.currentWorkplace(chatId)?.path));
    const chosen = this.resolveWorkplace(target);
    if (!chosen) return this.reply(chatId, tr('im.workplace.unknown', { target }));
    this.chatWorkplaces[chatId] = chosen.path;
    this.store.set(WORKPLACES_KEY, this.chatWorkplaces);
    return this.reply(chatId, tr('im.workplace.set', { path: chosen.path }));
  }

  private async permissionCommand(chatId: string, raw?: string) {
    const id = this.boundSession(chatId);
    if (!id) return this.reply(chatId, tr('im.noSession'));
    const current = this.hub.meta(id).mode;
    if (!raw) return this.reply(chatId, tr('im.permission.current', { mode: modeLabel(current) }));
    const mode = resolvePermissionMode(raw);
    if (!mode) return this.reply(chatId, tr('im.permission.unknown', { mode: raw }));
    this.hub.setMode(id, mode);
    return this.reply(chatId, tr('im.permission.set', { mode: modeLabel(mode) }));
  }

  private async personaCommand(chatId: string, raw?: string) {
    const id = this.boundSession(chatId);
    const cards = this.hub.personas.list();
    const current = id ? (this.hub.meta(id).personaId ?? null) : null;
    if (!raw) {
      const card =
        cards.find((item) => item.id === current) ?? cards.find((item) => item.id === this.chatPersonas[chatId]);
      if (!card) return this.reply(chatId, tr('im.persona.none'));
      const name = displayText(card.name) || tr('im.untitled');
      return this.reply(chatId, tr(card.id === current ? 'im.persona.current' : 'im.persona.next', { name }));
    }
    if (/^none$/i.test(raw)) {
      if (id && current) this.hub.update(id, { personaId: null });
      this.forgetChatPersona(chatId);
      return this.reply(chatId, tr('im.persona.cleared'));
    }
    const listed = /^\d+$/.test(raw) ? this.lastPersonaLists.get(chatId)?.[Number(raw) - 1] : undefined;
    const card = listed ? cards.find((item) => item.id === listed) : resolvePersona(cards, raw);
    if (!card) return this.reply(chatId, tr('im.persona.unknown', { target: raw }));
    if (id) {
      try {
        this.hub.update(id, { personaId: card.id });
      } catch {
        return this.reply(chatId, tr('im.persona.unknown', { target: raw }));
      }
    }
    // Also the default for the next `/new`, so a persona chosen before starting works.
    this.chatPersonas[chatId] = card.id;
    this.store.set(PERSONAS_KEY, this.chatPersonas);
    const name = displayText(card.name) || tr('im.untitled');
    return this.reply(chatId, [tr('im.persona.set', { name }), ...(id ? [] : [tr('im.persona.pending')])].join('\n'));
  }

  /** The project whose MCP configuration applies to this chat: its workspace, else its bound session's. */
  private mcpProject(chatId: string): string | null {
    const workplace = this.currentWorkplace(chatId)?.path;
    if (workplace) return workplace;
    const id = this.liveBinding(chatId);
    return id ? this.hub.meta(id).projectPath : null;
  }

  private async mcpCommand(chatId: string, target?: string) {
    const project = this.mcpProject(chatId);
    const list = this.hub.customize.connectors(project);
    if (!target) {
      this.lastMcpLists.set(
        chatId,
        list.map((item) => item.name),
      );
      return this.reply(chatId, formatMcpServers(list));
    }
    const index = /^\d+$/.test(target) ? Number(target) - 1 : -1;
    const listed = this.lastMcpLists.get(chatId);
    const name = listed ? listed[index] : list[index]?.name;
    const connector = index >= 0 && name ? list.find((item) => item.name === name) : undefined;
    if (!connector) return this.reply(chatId, tr('im.mcp.unknown', { target }));
    const enabled = !connector.enabled;
    await this.hub.customize.setConnectorEnabled(connector.name, connector.scope, enabled, project);
    this.hub.resourceChanged('customize');
    return this.reply(chatId, tr(enabled ? 'im.mcp.toggledOn' : 'im.mcp.toggledOff', { name: connector.name }));
  }

  private setRuntime(id: ChannelId, next: ChannelRuntime) {
    this.runtime = { ...this.runtime, [id]: next };
    this.hub.resourceChanged('channels');
  }

  private async apply() {
    for (const adapter of this.adapters.values()) await adapter.stop().catch(() => undefined);
    this.adapters.clear();
    for (const id of CHANNEL_IDS) {
      const channel = this.config[id];
      if (!channel.enabled) {
        this.setRuntime(id, { ...EMPTY_CHANNEL_RUNTIME[id] });
        continue;
      }
      this.setRuntime(id, { state: 'starting', chats: 0 });
      try {
        const bot =
          id === 'qq'
            ? await this.startQQ(channel)
            : id === 'weixin'
              ? await this.startWeixin(channel)
              : await this.startTelegram(channel);
        this.setRuntime(id, { state: 'ready', bot, chats: 0 });
      } catch (error) {
        this.setRuntime(id, {
          state: 'error',
          chats: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async startTelegram(channel: ChannelConfig): Promise<string> {
    const telegram = new TelegramChannel(
      channel.token,
      (message) =>
        void this.deliver({
          channel: 'telegram',
          chatId: message.chatId,
          text: message.text,
          ...(message.username ? { from: `@${message.username}` } : {}),
        }),
    );
    const me = await telegram.me();
    await telegram.start();
    this.adapters.set('telegram', telegram);
    return me.username;
  }

  private async startQQ(channel: ChannelConfig): Promise<string> {
    const credentials = parseQQCredentials(channel.token);
    if (!credentials) throw new Error(tr('im.error.qqToken'));
    const qq = new QQChannel(
      credentials,
      (message) =>
        void this.deliver({
          channel: 'qq',
          chatId: message.chatId,
          text: message.text,
          msgId: message.msgId,
          ...(message.from ? { from: message.from } : {}),
        }),
    );
    const name = await qq.ready();
    await qq.start();
    this.adapters.set('qq', qq);
    return name;
  }

  private async startWeixin(channel: ChannelConfig): Promise<string> {
    const weixin = new WeixinChannel(
      channel.token,
      (message) =>
        void this.deliver({
          channel: 'weixin',
          chatId: message.chatId,
          text: message.text,
          // A reply quotes this turn's context token; a proactive send may leave it out.
          ...(message.contextToken ? { msgId: message.contextToken } : {}),
          ...(message.from ? { from: message.from } : {}),
        }),
      (error) => {
        // The gateway refused the login: stop pretending to be online and ask for a new scan.
        this.adapters.delete('weixin');
        this.setRuntime('weixin', { state: 'error', chats: this.runtime.weixin.chats, error: error.message });
      },
    );
    const name = await weixin.ready();
    await weixin.start();
    this.adapters.set('weixin', weixin);
    return name;
  }

  /** Start a ClawBot QR login; the settings page shows the image and then polls `weixinPoll`. */
  weixinLogin() {
    return WeixinChannel.beginLogin(CHANNEL_IDS.map((id) => this.config[id]?.token).filter((t) => Boolean(t)));
  }

  weixinPoll(qrcode: string) {
    return WeixinChannel.pollLogin(qrcode);
  }

  /** One inbound message, whatever channel produced it. Serialised per chat: a second message waits for
   * the first turn to be answered; `/force` can put a message at the front of that queue. */
  deliver(message: Inbound) {
    const channel = message.channel ?? 'telegram';
    if (this.chatChannels[message.chatId] !== channel) {
      this.chatChannels[message.chatId] = channel;
      this.store.set(CHAT_CHANNELS_KEY, this.chatChannels);
    }
    this.lastInboundAt.set(message.chatId, Date.now());
    if (message.msgId) this.chatMessage.set(message.chatId, message.msgId);
    const run = () =>
      this.handle({ ...message, channel }).catch(async (error) => {
        await this.reply(message.chatId, tr('im.error.generic', { error: String(error?.message ?? error) }));
      });
    const command = parseCommand(message.text);
    // Confirmation answers, stop, force and status have to get through while a prompt is still waiting.
    if (IMMEDIATE_COMMANDS.has(command.kind)) return run();
    // A plain message may answer an option question waiting on the bound session. It has to pass
    // straight through: queueing it behind the very turn waiting for the answer would deadlock the chat.
    if (command.kind === 'prompt' && !/^\s*\//u.test(message.text)) {
      return this.canAnswerInChat(message.chatId, message.text).then(
        (answerable) => (answerable ? run() : this.enqueue(message.chatId, run, true)),
        () => this.enqueue(message.chatId, run, true),
      );
    }
    return this.enqueue(message.chatId, run, command.kind === 'prompt');
  }

  private enqueue(chatId: string, run: () => Promise<void>, acknowledge: boolean): Promise<void> {
    const queue = this.queues.get(chatId);
    if (!queue) {
      const next: ChatQueue = { tasks: [] };
      this.queues.set(chatId, next);
      return this.drain(chatId, next, run);
    }
    if (acknowledge) void this.reply(chatId, tr('im.queued'));
    return new Promise<void>((resolve) => {
      queue.tasks.push(async () => {
        try {
          await run();
        } finally {
          resolve();
        }
      });
    });
  }

  /** Put one job ahead of the messages already waiting in the chat's queue. */
  private enqueueFront(chatId: string, run: () => Promise<void>): Promise<void> {
    const queue = this.queues.get(chatId);
    if (!queue) {
      const next: ChatQueue = { tasks: [] };
      this.queues.set(chatId, next);
      return this.drain(chatId, next, run);
    }
    return new Promise<void>((resolve) => {
      queue.tasks.unshift(async () => {
        try {
          await run();
        } finally {
          resolve();
        }
      });
    });
  }

  private async drain(chatId: string, queue: ChatQueue, first: () => Promise<void>) {
    let job: (() => Promise<void>) | undefined = first;
    try {
      while (job) {
        await job();
        job = queue.tasks.shift();
      }
    } finally {
      if (this.queues.get(chatId) === queue) this.queues.delete(chatId);
    }
  }

  private async reply(chatId: string, text: string) {
    const target = this.outbound(chatId);
    if (!target) return;
    await target.adapter.send(chatId, clip(text, MAX_REPLY), target.replyTo).catch(() => undefined);
  }

  /** Where a chat's replies go, if the channel is connected and still in its reply window. */
  private outbound(chatId: string) {
    const channel = this.chatChannels[chatId] ?? CHANNEL_IDS.find((id) => this.adapters.has(id));
    if (!channel) return undefined;
    // Outside the window the gateway would refuse it anyway; dropping it keeps the log quiet.
    if (channel === 'weixin' && Date.now() - (this.lastInboundAt.get(chatId) ?? 0) > WEIXIN_REPLY_WINDOW_MS)
      return undefined;
    const adapter = this.adapters.get(channel);
    if (!adapter) return undefined;
    return { channel, adapter, replyTo: this.chatMessage.get(chatId) };
  }

  private async sendFiles(chatId: string, files: readonly PresentedFile[]) {
    if (!files.length) return;
    const target = this.outbound(chatId);
    if (!target) return;
    for (const file of files) {
      const name = file.path.split(/[\\/]/).pop() || file.path;
      if (!target.adapter.sendFile) {
        await this.reply(chatId, tr('im.file.unsupported', { name }));
        continue;
      }
      await target.adapter.sendFile(chatId, file.path, target.replyTo).catch(async (error) => {
        await this.reply(chatId, tr('im.file.failed', { name, error: String(error?.message ?? error) }));
      });
    }
  }

  private async handle(message: Inbound) {
    const { chatId } = message;
    const channel: ChannelId = message.channel ?? 'telegram';
    const current = this.runtime[channel];
    this.setRuntime(channel, { ...current, chats: current.chats + 1, lastChat: chatId });
    if (
      !chatAllowed(this.config[channel].allow, {
        id: chatId,
        ...(message.from ? { username: message.from.replace(/^@/, '') } : {}),
      })
    ) {
      await this.reply(chatId, tr('im.denied', { chat: message.from ? `${message.from} (${chatId})` : chatId }));
      return;
    }
    const command = parseCommand(message.text);
    const explicit = /^\s*\//u.test(message.text);
    switch (command.kind) {
      case 'help':
        return this.reply(chatId, helpText());
      case 'sessions': {
        const workplace = this.currentWorkplace(chatId);
        const known = this.hub.list().filter((session) => !session.archived);
        const sessions =
          command.all || !workplace
            ? known
            : known.filter(
                (session) =>
                  session.projectPath && projectPathKey(session.projectPath) === projectPathKey(workplace.path),
              );
        const limit = command.all ? null : (command.limit ?? DEFAULT_SESSION_LIST_LIMIT);
        // Remember exactly what was numbered, so `/session N` cannot drift after a workplace switch.
        const shown = limit === null ? sessions : sessions.slice(0, limit);
        this.lastSessionLists.set(
          chatId,
          shown.map((session) => session.id),
        );
        return this.reply(
          chatId,
          formatSessions(sessions, this.boundSession(chatId), {
            limit,
            scope: command.all || !workplace ? null : workplace.path,
          }),
        );
      }
      case 'usage':
        return this.reply(chatId, usageText(command.name));
      case 'status':
        return this.reply(chatId, this.statusText(this.boundSession(chatId)));
      case 'bind': {
        if (!command.session) {
          const id = this.boundSession(chatId);
          return this.reply(
            chatId,
            id
              ? tr('im.bind.current', { title: this.hub.meta(id).title || id.slice(0, 8), id: id.slice(0, 8) })
              : tr('im.noSession'),
          );
        }
        const target = this.resolveSession(chatId, command.session);
        if (!target) return this.reply(chatId, tr('im.use.unknown', { id: command.session }));
        this.bind(chatId, target.id);
        this.rememberWorkplace(chatId, target.projectPath);
        return this.reply(chatId, tr('im.use.ok', { title: target.title || target.id.slice(0, 8) }));
      }
      case 'workplace':
        return this.workplaceCommand(chatId, command.target);
      case 'workplaces':
        return this.reply(chatId, formatWorkplaces(this.workplaces(), this.currentWorkplace(chatId)?.path));
      case 'permission':
        return this.permissionCommand(chatId, command.mode);
      case 'permissions': {
        const id = this.boundSession(chatId);
        return this.reply(chatId, formatPermissions(id ? this.hub.meta(id).mode : null));
      }
      case 'persona':
        return this.personaCommand(chatId, command.target);
      case 'personas': {
        const id = this.boundSession(chatId);
        const cards = this.hub.personas.list();
        this.lastPersonaLists.set(
          chatId,
          cards.map((card) => card.id),
        );
        return this.reply(
          chatId,
          formatPersonas(cards, id ? (this.hub.meta(id).personaId ?? null) : null, this.chatPersonas[chatId] ?? null),
        );
      }
      case 'mcp':
        return this.mcpCommand(chatId, command.target);
      case 'new': {
        const meta = await this.createChatSession(chatId, command.title);
        if (!meta) return;
        return this.reply(
          chatId,
          tr('im.new.ok', { title: meta.title || meta.id.slice(0, 8), id: meta.id.slice(0, 8) }),
        );
      }
      case 'stop': {
        const id = this.boundSession(chatId);
        if (!id) return this.reply(chatId, tr('im.noSession'));
        this.hub.abort(id);
        return this.reply(chatId, tr('im.stop.ok'));
      }
      case 'force': {
        if (!command.text) return this.reply(chatId, tr('im.force.empty'));
        const text = command.text;
        const id = this.liveBinding(chatId);
        if (!id) return this.promptOrCreate(chatId, text, 'steer');
        // A running turn takes it at the next step boundary (pi steer), before the full turn ends.
        if (this.active.has(id) || this.hub.isRunning(id)) {
          await this.hub.prompt(id, { text, attachments: [] }, 'steer', 'user');
          return;
        }
        return this.enqueueFront(chatId, () => this.promptOrCreate(chatId, text, 'steer'));
      }
      case 'pending': {
        const id = this.boundSession(chatId);
        if (!id) return this.reply(chatId, tr('im.noSession'));
        return this.reply(chatId, await this.pendingText(id));
      }
      case 'answer': {
        if (!explicit) {
          const answered = await this.answerFromText(chatId, message.text);
          if (answered !== undefined) return this.reply(chatId, answered);
        }
        const id = this.boundSession(chatId);
        if (!id) return this.reply(chatId, tr('im.noSession'));
        return this.reply(chatId, await this.answerFirst(id, command.approve));
      }
      case 'prompt': {
        if (!command.text) return this.reply(chatId, tr('im.emptyPrompt'));
        if (!explicit) {
          const answered = await this.answerFromText(chatId, command.text);
          if (answered !== undefined) return this.reply(chatId, answered);
        }
        return this.promptOrCreate(chatId, command.text);
      }
      case 'unknown':
        return this.reply(chatId, tr('im.unknown', { name: command.name }));
    }
  }

  private findSession(idOrPrefix: string): SessionSummary | undefined {
    const needle = idOrPrefix.trim().toLowerCase();
    return this.hub
      .list()
      .find((s) => !s.archived && (s.id.toLowerCase() === needle || s.id.toLowerCase().startsWith(needle)));
  }

  /** Start a session for a chat: its workplace, persona and the app's default model; binds the chat to it. */
  private async createChatSession(chatId: string, title?: string) {
    const workplace = this.currentWorkplace(chatId);
    const kind = workplace?.kind ?? 'work';
    const folder = workplace?.path ?? this.hub.projects.workFolders()[0]?.path ?? null;
    // A chat-created session has no window to pick a model in, so it takes the app's default one.
    const { models, defaultModel } = await this.hub.listModels();
    const first = models[0];
    const model = defaultModel ?? (first ? `${first.provider}/${first.id}` : null);
    if (!model) {
      await this.reply(chatId, tr('im.error.noModel'));
      return undefined;
    }
    const persona = this.chatPersona(chatId);
    const meta = await this.hub.create({
      kind,
      projectPath: folder,
      ...(kind === 'code' ? { worktree: true } : {}),
      model,
      ...(persona ? { personaId: persona.id } : {}),
      ...(title ? { title } : {}),
    });
    this.bind(chatId, meta.id);
    return meta;
  }

  private async promptOrCreate(chatId: string, text: string, behavior: StreamingBehavior = 'followUp') {
    let id = this.liveBinding(chatId);
    if (!id) {
      const meta = await this.createChatSession(chatId);
      if (!meta) return;
      id = meta.id;
    }
    if (this.active.has(id) || this.hub.isRunning(id)) await this.reply(chatId, tr('im.queued'));
    return this.runPrompt(chatId, id, text, behavior);
  }

  private statusText(id: string | undefined): string {
    if (!id) return tr('im.noSession');
    const meta = this.hub.meta(id);
    const state = this.hub.sessionState(id);
    const running = this.hub.isRunning(id);
    const lines = [
      `${meta.title || meta.id.slice(0, 8)}`,
      tr('im.status.id', { id: meta.id.slice(0, 8) }),
      tr('im.status.state', { state: running ? tr('im.status.running') : tr('im.status.idle') }),
      tr('im.status.model', { model: state?.model ?? tr('im.status.none') }),
    ];
    const tokens = state?.stats?.tokens;
    if (tokens) lines.push(tr('im.status.tokens', { input: tokens.input ?? 0, output: tokens.output ?? 0 }));
    return lines.join('\n');
  }

  private async pendingText(id: string): Promise<string> {
    const { pending } = await this.hub.open(id);
    return formatPending(pending);
  }

  /** Whether a plain message can be consumed as the answer to the bound session's pending request. */
  private async canAnswerInChat(chatId: string, text: string): Promise<boolean> {
    const id = this.liveBinding(chatId);
    if (!id) return false;
    const { pending } = await this.hub.open(id);
    const first = pending[0];
    if (!first) return false;
    return acceptsFreeAnswer(first) || interpretPendingReply(first, text) !== undefined;
  }

  /** Answer the first pending request from plain chat text: option numbers, yes/no, or free text. */
  private async answerFromText(chatId: string, text: string): Promise<string | undefined> {
    const id = this.liveBinding(chatId);
    if (!id) return undefined;
    const { pending } = await this.hub.open(id);
    const first = pending[0];
    if (!first) return undefined;
    const reply = interpretPendingReply(first, text);
    if (!reply) {
      return first.kind === 'questions' ? tr('im.answer.format', { count: first.questions.length }) : undefined;
    }
    this.hub.respond(id, first.id, reply.response);
    const title = displayText(first.title.split('\n')[0]);
    if (reply.verdict === 'yes') return tr('im.answer.yes', { title });
    if (reply.verdict === 'no') return tr('im.answer.no', { title });
    const label = reply.label.length > 80 ? `${reply.label.slice(0, 80)}…` : reply.label;
    return tr('im.answer.done', { title, answer: label });
  }

  private async answerFirst(id: string, approve: boolean): Promise<string> {
    const { pending } = await this.hub.open(id);
    const first = pending[0];
    if (!first) return tr('im.pending.none');
    const response = this.answerResponse(first, approve);
    if (!response) return tr('im.answer.unsupported');
    this.hub.respond(id, first.id, response);
    const title = displayText(first.title);
    return approve ? tr('im.answer.yes', { title }) : tr('im.answer.no', { title });
  }

  /** What an explicit `/yes` or `/no` means for each kind of request; undefined when only the window can answer it. */
  private answerResponse(request: UiRequest, approve: boolean): UiResponse | undefined {
    switch (request.kind) {
      case 'permission':
        return { value: approve ? PERMISSION_CHOICES[0] : PERMISSION_CHOICES[2] };
      case 'confirm':
        return { confirmed: approve };
      case 'plan':
        return { value: approve ? PLAN_CHOICES[1] : PLAN_CHOICES[2] };
      case 'questions':
      case 'select':
      case 'input':
      case 'editor':
        return approve ? undefined : { cancelled: true };
    }
  }

  private async runPrompt(chatId: string, id: string, text: string, behavior: StreamingBehavior = 'followUp') {
    this.answers.delete(id);
    this.outputs.delete(id);
    this.awaiting.set(id, (this.awaiting.get(id) ?? 0) + 1);
    try {
      await this.hub.prompt(id, { text, attachments: [] }, behavior, 'user');
      const started = Date.now();
      // `prompt` resolves before the turn is reported as running, so wait for it to show up before
      // waiting for it to end; a slash command that never runs simply falls through.
      while (!this.active.has(id) && !this.hub.isRunning(id) && Date.now() - started < TURN_START_MS)
        await sleep(TURN_POLL_MS / 4);
      let told = '';
      while (this.active.has(id) || this.hub.isRunning(id)) {
        const requests = this.waiting.get(id) ?? [];
        const pending = requests.length ? formatPending(requests) : '';
        if (pending && pending !== told) {
          told = pending;
          await this.reply(chatId, pending);
        }
        await sleep(TURN_POLL_MS);
      }
      // The event stream has the turn's own answer; the transcript is the fallback for a replayed session.
      const answer = this.answers.get(id) ?? lastAssistantText((await this.hub.open(id)).messages);
      await this.reply(chatId, answer || tr('im.reply.empty'));
      await this.sendFiles(chatId, this.takeOutputs(id));
    } finally {
      const count = (this.awaiting.get(id) ?? 1) - 1;
      if (count > 0) this.awaiting.set(id, count);
      else this.awaiting.delete(id);
    }
  }
}
