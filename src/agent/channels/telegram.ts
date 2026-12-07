// Telegram Bot API over plain fetch: long polling for updates (no webhook, no public address) and
// messages back. Everything else — who may talk to it, what a message means — belongs to the service.
import { tr } from '@shared/i18n/runtime';

const API = 'https://api.telegram.org';
/** Long-poll window the server holds the request open for. */
const POLL_TIMEOUT_S = 25;
/** Telegram's own limit is 4096; keep a margin for the chunk header. */
const MAX_MESSAGE = 3900;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;
const SEND_TIMEOUT_MS = 15_000;

export interface InboundMessage {
  chatId: string;
  /** @username of the chat, when it has one. */
  username?: string;
  /** Sender's display name, for the log. */
  from?: string;
  text: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    text?: string;
    chat?: { id: number; username?: string; first_name?: string; title?: string };
    from?: { username?: string; first_name?: string };
  };
}

/** Split a long answer the way a chat app wants it: whole lines where possible. */
export function chunk(text: string, limit = MAX_MESSAGE): string[] {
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

export class TelegramChannel {
  private stopped = false;
  private running: Promise<void> | null = null;
  private abort: AbortController | null = null;

  constructor(
    private readonly token: string,
    private readonly onMessage: (message: InboundMessage) => void,
  ) {}

  private url(method: string) {
    return `${API}/bot${this.token}/${method}`;
  }

  private async call<T>(method: string, body: unknown, timeoutMs = SEND_TIMEOUT_MS): Promise<T> {
    const res = await fetch(this.url(method), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (!payload?.ok) throw new Error(payload?.description ?? `Telegram ${method} failed (HTTP ${res.status})`);
    return payload.result as T;
  }

  /** Who the token belongs to; also the health check before the poll loop starts. */
  async me(): Promise<{ username: string }> {
    try {
      const bot = await this.call<{ username?: string; first_name?: string }>('getMe', {});
      return { username: bot.username ?? bot.first_name ?? 'bot' };
    } catch (error) {
      throw new Error(tr('im.error.token', { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  /** Poll until `stop()`. Resolves when the loop has exited. */
  async start(): Promise<void> {
    this.stopped = false;
    this.running = this.loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort?.abort();
    await this.running?.catch(() => undefined);
    this.running = null;
  }

  async send(chatId: string, text: string): Promise<void> {
    for (const part of chunk(text)) {
      await this.call('sendMessage', {
        chat_id: chatId,
        text: part,
        disable_web_page_preview: true,
      }).catch((error) => {
        throw new Error(tr('im.error.send', { error: error instanceof Error ? error.message : String(error) }));
      });
    }
  }

  private async loop(): Promise<void> {
    let offset = 0;
    let delay = RETRY_MIN_MS;
    while (!this.stopped) {
      const abort = new AbortController();
      this.abort = abort;
      const timeout = setTimeout(() => abort.abort(), (POLL_TIMEOUT_S + 10) * 1000);
      try {
        const updates = await this.call<TelegramUpdate[]>(
          'getUpdates',
          { offset, timeout: POLL_TIMEOUT_S, allowed_updates: ['message'] },
          (POLL_TIMEOUT_S + 10) * 1000,
        );
        delay = RETRY_MIN_MS;
        for (const update of updates) {
          offset = update.update_id + 1;
          const message = update.message;
          const chat = message?.chat;
          const text = message?.text?.trim();
          if (!chat || !text) continue;
          this.onMessage({
            chatId: String(chat.id),
            ...(chat.username ? { username: chat.username } : {}),
            ...(chat.title || chat.first_name || message?.from?.first_name
              ? { from: chat.title ?? chat.first_name ?? message?.from?.first_name }
              : {}),
            text,
          });
        }
      } catch (error) {
        if (this.stopped) break;
        // A held poll that times out locally is normal; anything else backs off before trying again.
        if ((error as Error).name !== 'TimeoutError' && (error as Error).name !== 'AbortError')
          await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      } finally {
        clearTimeout(timeout);
      }
    }
  }
}
