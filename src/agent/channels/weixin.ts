// WeChat ClawBot over Tencent's iLink bot protocol (ilinkai.weixin.qq.com): the user scans a QR once,
// the host gets a bot token, then long-polls for messages and answers with the context token that
// started the turn. Replies are text plus uploaded files; incoming non-text items are ignored.
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { WeixinLogin, WeixinStatus } from '@shared/channels';
import { tr } from '@shared/i18n/runtime';

const BASE = 'https://ilinkai.weixin.qq.com';
const CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c';
const CDN_HOST = 'novac2c.cdn.weixin.qq.com';
const BOT_TYPE = '3';
/** What the official client reports; the gateway rejects some versions outright. */
const PROTOCOL_VERSION = '2.4.6';
const APP_ID = 'bot';
const CLIENT_VERSION = (2 << 16) | (4 << 8) | 6;
const LONG_POLL_TIMEOUT_MS = 35_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const UPLOAD_RETRIES = 3;
const MEDIA_FILE = 3;
const ITEM_TEXT = 1;
const ITEM_FILE = 4;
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

const baseInfo = () => ({ channel_version: PROTOCOL_VERSION, bot_agent: 'Pi-studio/1.0' });

/** iLink's encrypted upload has no separate padding message beyond AES-ECB PKCS#7. */
const aesEcbPaddedSize = (size: number) => Math.ceil((size + 1) / 16) * 16;

/** The upload CDN URL must stay on WeChat's own CDN; never follow a provider-supplied redirect. */
function trustedUploadUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('WeChat returned an invalid upload address.');
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== CDN_HOST ||
    (url.port && url.port !== '443') ||
    url.pathname !== '/c2c/upload' ||
    url.username ||
    url.password
  ) {
    throw new Error('WeChat returned an untrusted upload address.');
  }
  url.hash = '';
  return url;
}

function uploadUrl(response: Json, fileKey: string): URL {
  const full = text(response.upload_full_url);
  if (full) return trustedUploadUrl(full);
  const param = text(response.upload_param);
  if (!param) throw new Error('WeChat returned no file upload address.');
  const url = new URL(`${CDN_BASE}/upload`);
  url.searchParams.set('encrypted_query_param', param);
  url.searchParams.set('filekey', fileKey);
  return trustedUploadUrl(url.toString());
}

/** iLink can report an application error in a 200 response too. */
function providerError(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Json;
  for (const field of ['ret', 'errcode']) {
    const value = record[field];
    if (value !== undefined && value !== 0 && value !== '0') return String(value);
  }
  return undefined;
}

/** Encrypt one file with aes-128-ecb: what the CDN upload expects and what media.aes_key names. */
function encryptUpload(bytes: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(bytes), cipher.final()]);
}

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
            item_list: [{ type: ITEM_TEXT, text_item: { text: part } }],
            ...(contextToken ? { context_token: contextToken } : {}),
          },
          base_info: baseInfo(),
        },
      }).catch((error) => {
        throw new Error(tr('im.error.send', { error: error instanceof Error ? error.message : String(error) }));
      });
    }
  }

  /** Upload a local file to WeChat's CDN and send it as a file message. */
  async sendFile(chatId: string, filePath: string, contextToken?: string): Promise<void> {
    const fileName = path.basename(filePath);
    if (!fileName) throw new Error(tr('im.error.fileName'));
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch (error) {
      throw new Error(
        tr('im.error.fileRead', { name: fileName, error: error instanceof Error ? error.message : String(error) }),
      );
    }
    const fileKey = randomBytes(16).toString('hex');
    const aesKey = randomBytes(16);
    const rawMd5 = createHash('md5').update(bytes).digest('hex');
    const ciphertextSize = aesEcbPaddedSize(bytes.byteLength);
    const upload = await call<Json>('ilink/bot/getuploadurl', {
      token: this.token,
      body: {
        filekey: fileKey,
        media_type: MEDIA_FILE,
        to_user_id: chatId,
        rawsize: bytes.byteLength,
        rawfilemd5: rawMd5,
        filesize: ciphertextSize,
        no_need_thumb: true,
        aeskey: aesKey.toString('hex'),
        base_info: baseInfo(),
      },
    }).catch((error) => {
      throw new Error(
        tr('im.error.fileUpload', { name: fileName, error: error instanceof Error ? error.message : String(error) }),
      );
    });
    const uploadRejection = providerError(upload);
    if (uploadRejection)
      throw new Error(tr('im.error.fileUpload', { name: fileName, error: `WeChat rejected it (${uploadRejection})` }));
    const target = uploadUrl(upload, fileKey);
    const ciphertext = encryptUpload(bytes, aesKey);
    let downloadParam: string | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < UPLOAD_RETRIES && !downloadParam; attempt++) {
      try {
        const response = await fetch(target, {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(ciphertext.byteLength),
          },
          body: new Uint8Array(ciphertext),
          redirect: 'error',
          signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        });
        if (!response.ok) {
          const error = new Error(`WeChat file upload failed (HTTP ${response.status})`);
          if (response.status >= 400 && response.status < 500) throw error;
          lastError = error;
          await response.body?.cancel().catch(() => undefined);
          continue;
        }
        downloadParam = text(response.headers.get('x-encrypted-param'));
        if (!downloadParam) lastError = new Error('WeChat file upload returned no download parameter.');
      } catch (error) {
        lastError = error;
        // A 4xx refusal is final; network and 5xx failures may be retried.
        if (error instanceof Error && /HTTP 4\d\d/.test(error.message)) break;
      }
    }
    if (!downloadParam) {
      throw new Error(
        tr('im.error.fileUpload', {
          name: fileName,
          error: lastError instanceof Error ? lastError.message : String(lastError ?? 'no upload response'),
        }),
      );
    }
    const media = {
      encrypt_query_param: downloadParam,
      aes_key: Buffer.from(aesKey.toString('hex')).toString('base64'),
      encrypt_type: 1,
    };
    const response = await call<Json>('ilink/bot/sendmessage', {
      token: this.token,
      body: {
        msg: {
          from_user_id: '',
          to_user_id: chatId,
          client_id: `pidesk-weixin-${randomUUID()}`,
          message_type: 2,
          message_state: 2,
          item_list: [
            {
              type: ITEM_FILE,
              file_item: {
                media,
                file_name: fileName,
                len: String(bytes.byteLength),
              },
            },
          ],
          ...(contextToken ? { context_token: contextToken } : {}),
        },
        base_info: baseInfo(),
      },
    }).catch((error) => {
      throw new Error(
        tr('im.error.fileSend', { name: fileName, error: error instanceof Error ? error.message : String(error) }),
      );
    });
    const sendRejection = providerError(response);
    if (sendRejection)
      throw new Error(tr('im.error.fileSend', { name: fileName, error: `WeChat rejected it (${sendRejection})` }));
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
