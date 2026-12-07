// QQ's official bot platform over the raw HTTP + WebSocket API (no SDK): an app id/secret buys an
// access token, the token opens the gateway socket, and C2C / group-@ messages are answered passively
// with the message id that started them. Content is plain text; markup is not worth the escaping.
import { tr } from '@shared/i18n/runtime';

const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
const API = 'https://api.sgroup.qq.com';
/** GROUP_AND_C2C_EVENT: private messages and @-mentions in a group. */
const INTENTS = 1 << 25;
const MAX_CONTENT = 1800;
const TOKEN_MARGIN_MS = 60_000;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;

export interface QQCredentials {
  appId: string;
  secret: string;
}

/** `appId:secret` is what the settings field holds: one line, no second input to explain. */
export function parseQQCredentials(raw: string): QQCredentials | undefined {
  const match = /^(\d{5,}):([A-Za-z0-9_-]{8,})$/.exec(raw.trim());
  return match ? { appId: match[1], secret: match[2] } : undefined;
}

export interface QQMessage {
  /** `c2c:<openid>` or `group:<group_openid>`; this is what the allow list matches. */
  chatId: string;
  openid: string;
  groupOpenId?: string;
  text: string;
  msgId: string;
  from?: string;
}

export interface Dispatch {
  op: number;
  t?: string;
  s?: number;
  d?: Record<string, unknown>;
}

/** A message event carries its author under different keys per scene. */
export function messageFromDispatch(
  dispatch: Dispatch,
): { chatId: string; openid: string; groupOpenId?: string; msgId: string; text: string; from?: string } | undefined {
  const d = dispatch.d;
  if (!d) return undefined;
  const author = (d.author ?? {}) as { user_openid?: string; member_openid?: string; username?: string };
  const raw = typeof d.content === 'string' ? d.content : '';
  // A group @ starts with `<@!botid>`; the command parser should not see it.
  const text = raw.replace(/<@!?\d+>/g, '').trim();
  const msgId = typeof d.id === 'string' ? d.id : '';
  if (!text || !msgId) return undefined;
  if (dispatch.t === 'GROUP_AT_MESSAGE_CREATE') {
    const group = typeof d.group_openid === 'string' ? d.group_openid : '';
    const openid = author.member_openid ?? '';
    if (!group || !openid) return undefined;
    return { chatId: `group:${group}`, openid, groupOpenId: group, msgId, text, from: openid };
  }
  const openid = author.user_openid ?? '';
  if (!openid) return undefined;
  return { chatId: `c2c:${openid}`, openid, msgId, text, from: author.username ?? openid };
}

export class QQChannel {
  private socket: WebSocket | null = null;
  private stopped = false;
  private token: { value: string; expiresAt: number } | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  /** Per `msg_id` reply counter: QQ accepts several passive replies, each with its own seq. */
  private readonly replySeq = new Map<string, number>();
  private retry = RETRY_MIN_MS;
  private botName = '';

  constructor(
    private readonly credentials: QQCredentials,
    private readonly onMessage: (message: QQMessage) => void,
  ) {}

  /** The bot's display name, for the settings page; also proves the credentials work. */
  get name() {
    return this.botName;
  }

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value;
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: this.credentials.appId, clientSecret: this.credentials.secret }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await res.json().catch(() => null)) as {
      access_token?: string;
      expires_in?: number | string;
      message?: string;
    } | null;
    if (!payload?.access_token) throw new Error(payload?.message ?? `QQ token request failed (HTTP ${res.status})`);
    const ttl = Number(payload.expires_in ?? 7200) * 1000;
    this.token = { value: payload.access_token, expiresAt: Date.now() + Math.max(60_000, ttl - TOKEN_MARGIN_MS) };
    return payload.access_token;
  }

  private async api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await fetch(`${API}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `QQBot ${await this.accessToken()}`,
        'content-type': 'application/json',
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      const detail = payload && typeof payload === 'object' ? JSON.stringify(payload).slice(0, 200) : '';
      throw new Error(`QQ API ${path} failed (HTTP ${res.status}) ${detail}`.trim());
    }
    return payload as T;
  }

  /** Who the bot is, so a bad app id fails before the socket opens. */
  async ready(): Promise<string> {
    const me = await this.api<{ username?: string; id?: string }>('/users/@me');
    this.botName = me.username ?? me.id ?? 'bot';
    return this.botName;
  }

  /** Connect and serve until `stop()`. Resolves once the gateway says the session is up. */
  async start(onReady?: () => void): Promise<void> {
    this.stopped = false;
    await this.connect(onReady);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.socket?.close();
    this.socket = null;
  }

  async send(chatId: string, text: string, replyTo?: string): Promise<void> {
    const [kind, id] = chatId.split(':', 2);
    const path = kind === 'group' ? `/v2/groups/${id}/messages` : `/v2/users/${id}/messages`;
    for (const part of splitContent(text)) {
      const msgId = replyTo ?? undefined;
      const seq = msgId ? (this.replySeq.get(msgId) ?? 0) + 1 : undefined;
      if (msgId && seq !== undefined) this.replySeq.set(msgId, seq);
      await this.api(path, {
        method: 'POST',
        body: {
          content: part,
          msg_type: 0,
          ...(msgId ? { msg_id: msgId, msg_seq: seq } : {}),
        },
      }).catch((error) => {
        throw new Error(tr('im.error.send', { error: error instanceof Error ? error.message : String(error) }));
      });
    }
  }

  /** The last reply id per chat, so a passive reply can answer within QQ's five-minute window. */
  private readonly lastMessage = new Map<string, string>();
  lastMsgId(chatId: string) {
    return this.lastMessage.get(chatId);
  }

  private async connect(onReady?: () => void) {
    const gateway = await this.api<{ url?: string }>('/gateway');
    if (!gateway.url) throw new Error('QQ gateway did not return a URL.');
    const socket = new WebSocket(gateway.url);
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const failed = (reason: string) => reject(new Error(reason));
      socket.addEventListener('open', () => undefined);
      socket.addEventListener('error', () => failed('The QQ gateway connection failed.'));
      socket.addEventListener('close', () => {
        if (!this.stopped) void this.reconnect(onReady);
      });
      socket.addEventListener('message', (event) => {
        let dispatch: Dispatch;
        try {
          dispatch = JSON.parse(String(event.data)) as Dispatch;
        } catch {
          return;
        }
        if (typeof dispatch.s === 'number') this.seq = dispatch.s;
        if (dispatch.op === 10) {
          const interval = Number((dispatch.d as { heartbeat_interval?: number })?.heartbeat_interval ?? 30_000);
          if (this.heartbeat) clearInterval(this.heartbeat);
          this.heartbeat = setInterval(() => this.beat(), interval);
          void this.identify(socket).then(
            () => {
              this.retry = RETRY_MIN_MS;
              onReady?.();
              resolve();
            },
            (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
          );
          return;
        }
        if (dispatch.op === 0 && dispatch.t) this.dispatch(dispatch);
      });
    });
  }

  private async identify(socket: WebSocket) {
    socket.send(
      JSON.stringify({
        op: 2,
        d: {
          token: `QQBot ${await this.accessToken()}`,
          intents: INTENTS,
          shard: [0, 1],
          properties: {},
        },
      }),
    );
  }

  private beat() {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ op: 1, d: this.seq }));
  }

  private dispatch(dispatch: Dispatch) {
    if (dispatch.t !== 'C2C_MESSAGE_CREATE' && dispatch.t !== 'GROUP_AT_MESSAGE_CREATE') return;
    const message = messageFromDispatch(dispatch);
    if (!message) return;
    this.lastMessage.set(message.chatId, message.msgId);
    this.onMessage(message);
  }

  private async reconnect(onReady?: () => void) {
    await new Promise((resolve) => setTimeout(resolve, this.retry));
    this.retry = Math.min(this.retry * 2, RETRY_MAX_MS);
    if (this.stopped) return;
    try {
      await this.connect(onReady);
    } catch {
      void this.reconnect(onReady);
    }
  }
}

/** QQ takes about 2000 characters; split on a line boundary where there is one. */
export function splitContent(text: string, limit = MAX_CONTENT): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const at = rest.lastIndexOf('\n', limit);
    const cut = at > limit / 2 ? at : limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length) out.push(rest);
  return out;
}
