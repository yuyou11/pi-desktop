// WeChat ClawBot over Tencent's iLink bot protocol (ilinkai.weixin.qq.com): the user scans a QR once,
// the host gets a bot token, then long-polls for messages and answers with the context token that
// started the turn. Text only — images and files are left unread rather than half-supported.
import { randomBytes, randomUUID } from 'node:crypto';
import type { WeixinLogin, WeixinStatus } from '@shared/channels';
import { tr } from '@shared/i18n/runtime';

const BASE = 'https://ilinkai.weixin.qq.com';
const BOT_TYPE = '3';
/** What the official client reports; the gateway rejects some versions outright. */
const PROTOCOL_VERSION = '2.4.6';
const APP_ID = 'bot';
const CLIENT_VERSION = (2 << 16) | (4 << 8) | 6;
const LONG_POLL_TIMEOUT_MS = 35_000;
const MAX_TEXT = 1800;

type Json = Record<string, unknown>;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

function headers(token?: string): Record<string, string> {
  const out: Record<string, string> = {
    'content-type': 'application/json',
    'iLink-App-Id': APP_ID,
    'iLink-App-ClientVersion': String(CLIENT_VERSION),
    // A fresh random uint32 as decimal text, base64 encoded: what the official client sends.
    'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64'),
  };
  if (token) {
    out.AuthorizationType = 'ilink_bot_token';
    out.Authorization = `Bearer ${token}`;
  }
  return out;
}

const baseInfo = () => ({ channel_version: PROTOCOL_VERSION, bot_agent: 'PiDesktop/1.0' });

async function call<T = Json>(
  path: string,
  init: { method?: string; body?: unknown; token?: string; timeoutMs?: number } = {},
): Promise<T> {
  const res = await fetch(`${BASE}/${path}`, {
    method: init.method ?? 'POST',
    headers: headers(init.token),
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(init.timeoutMs ?? 20_000),
  });
  const payload = (await res.json().catch(() => null)) as T | null;
  if (!res.ok) throw new Error(`WeChat ${path} failed (HTTP ${res.status})`);
  return (payload ?? ({} as T)) as T;
}

/** One WeChat message, as far as the bridge cares. */
export interface WeixinMessage {
  /** The ClawBot user id to answer. */
  chatId: string;
  text: string;
  /** The per-turn context token a reply must quote. */
  contextToken: string;
  from?: string;
}

/** One update to a message the bridge understands; anything else is ignored. */
export function readMessage(raw: unknown): WeixinMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const message = raw as Json;
  const from = text(message.from_user_id);
  const items = Array.isArray(message.item_list) ? message.item_list : [];
  const content = items
    .filter((item): item is Json => !!item && typeof item === 'object')
    .filter((item) => item.type === 1)
    // Join the raw item text: trimming each piece would glue words that were split across items.
    .map((item) => {
      const value = (item.text_item as Json | undefined)?.text;
      return typeof value === 'string' ? value : '';
    })
    .join('')
    .trim();
  if (!from || !content) return undefined;
  return { chatId: from, text: content, contextToken: text(message.context_token) ?? '', from };
}

/** A status is one of the protocol's words; only `confirmed` carries credentials. */
export function readStatus(payload: unknown): WeixinStatus {
  const body = (payload ?? {}) as Json;
  return {
    status: text(body.status) ?? 'wait',
    ...(text(body.bot_token) ? { token: text(body.bot_token)! } : {}),
  };
}

export class WeixinChannel {
  private stopped = false;
  private cursor = '';
  private loop: Promise<void> | null = null;
  private name = '';

  constructor(
    private readonly token: string,
    private readonly onMessage: (message: WeixinMessage) => void,
    /** A login that the gateway no longer accepts: the account has to be scanned again. */
    private readonly onExpired?: (error: Error) => void,
  ) {}

  get bot() {
    return this.name;
  }

  /** Ask for a QR to scan; the caller displays it and then polls `pollLogin`. */
  static async beginLogin(localTokens: string[] = []): Promise<WeixinLogin> {
    const response = await call<Json>(`ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(BOT_TYPE)}`, {
      body: { local_token_list: [...new Set(localTokens.filter(Boolean))].slice(-10) },
    });
    const qrcode = text(response.qrcode);
    const url = text(response.qrcode_img_content);
    if (!qrcode || !url) throw new Error(tr('im.error.weixinQr'));
    // The page renders the QR client-side in WeChat's lite app; open it and scan the screen.
    return { qrcode, url };
  }

  /** Read the scan state; `confirmed` is the only state that returns a bot token. */
  static async pollLogin(qrcode: string): Promise<WeixinStatus> {
    try {
      const response = await call<Json>(`ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`, {
        method: 'GET',
        timeoutMs: LONG_POLL_TIMEOUT_MS,
      });
      return readStatus(response);
    } catch (error) {
      // The gateway holds the request open until something happens; a local timeout just means
      // nobody has scanned yet.
      const name = (error as Error).name;
      if (name === 'TimeoutError' || name === 'AbortError') return { status: 'wait' };
      throw error;
    }
  }

  /**
   * Prove the token works before the loop starts: an expired token must fail on the settings page
   * instead of a loop that retries forever. A held long poll that times out locally means the token
   * was accepted.
   */
  async ready(): Promise<string> {
    try {
      await call('ilink/bot/getupdates', {
        token: this.token,
        timeoutMs: 5000,
        body: { get_updates_buf: '', base_info: baseInfo() },
      });
    } catch (error) {
      const name = (error as Error).name;
      if (name !== 'TimeoutError' && name !== 'AbortError') throw error;
    }
    this.name = 'ClawBot';
    return this.name;
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.loop = this.poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop?.catch(() => undefined);
    this.loop = null;
  }

  async send(chatId: string, content: string, contextToken?: string): Promise<void> {
    for (const part of splitText(content)) {
      await call('ilink/bot/sendmessage', {
        token: this.token,
        body: {
          msg: {
            from_user_id: '',
            to_user_id: chatId,
            client_id: `pidesk-weixin-${randomUUID()}`,
            message_type: 2,
            message_state: 2,
            item_list: [{ type: 1, text_item: { text: part } }],
            ...(contextToken ? { context_token: contextToken } : {}),
          },
          base_info: baseInfo(),
        },
      }).catch((error) => {
        throw new Error(tr('im.error.send', { error: error instanceof Error ? error.message : String(error) }));
      });
    }
  }

  private async poll() {
    while (!this.stopped) {
      try {
        const response = await call<Json & { msgs?: unknown[]; get_updates_buf?: string }>('ilink/bot/getupdates', {
          token: this.token,
          timeoutMs: LONG_POLL_TIMEOUT_MS,
          body: { get_updates_buf: this.cursor, base_info: baseInfo() },
        });
        const next = text(response.get_updates_buf);
        if (next) this.cursor = next;
        for (const raw of response.msgs ?? []) this.dispatch(raw);
      } catch (error) {
        if (this.stopped) return;
        const message = error instanceof Error ? error.message : String(error);
        // A refused token never comes back on its own: stop instead of retrying a dead login every
        // few seconds while the settings page claims the bot is online.
        if (/HTTP 40[13]/.test(message)) {
          this.stopped = true;
          this.onExpired?.(new Error(tr('im.error.weixinExpired')));
          return;
        }
        // A long poll that times out locally is normal; anything else waits before trying again.
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  private dispatch(raw: unknown) {
    const message = readMessage(raw);
    if (message) this.onMessage(message);
  }
}

/** The gateway takes ~1800 characters of text per message. */
export function splitText(content: string, limit = MAX_TEXT): string[] {
  const out: string[] = [];
  let rest = content;
  while (rest.length > limit) {
    const at = rest.lastIndexOf('\n', limit);
    const cut = at > limit / 2 ? at : limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length) out.push(rest);
  return out;
}
