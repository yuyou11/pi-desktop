// The value of `x-opencode-session`: one stable route key per conversation, so the
// gateway keeps hitting the node that holds that conversation's prompt cache.
// Kept out of `@shared` because it needs node:crypto and only the agent sends it.
import { createHash, randomUUID } from 'node:crypto';

/**
 * A printable-ASCII session id is used as is; anything else (or a value that
 * already looks hashed) becomes a stable `pr_`-prefixed digest, so the header
 * never carries raw ids with odd bytes and never carries conversation text.
 */
export function opencodeSessionValue(sessionId: string | undefined): string {
  if (!sessionId) return randomUUID();
  if (!/[^\x21-\x7e]/.test(sessionId) && !sessionId.startsWith('pr_')) return sessionId;
  return `pr_${createHash('sha256').update(sessionId, 'utf16le').digest('base64url')}`;
}
