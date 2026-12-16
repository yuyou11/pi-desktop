import katex from 'katex';

// Rendered-HTML snapshots for settled Markdown.
//
// Parsing a long reply (unified + KaTeX + highlight.js) and reconciling its React tree costs far more
// than inserting the HTML it produced. Once a message is finished, the transcript keeps its markup so
// remounting the conversation (switching sessions, reopening a page) only inserts HTML.
//
// A snapshot is display-only: the transcript still stores the original Markdown/LaTeX, and editing,
// quoting, retrying, context and token counts keep using that. The key carries everything the markup
// depends on - content, renderer revision, theme, fonts and locale (the copy label is translated) -
// so an edit, a theme/font change or an upgrade misses instead of showing stale markup.
// Cached code blocks and file links are handled by the transcript's event delegation.

/** Bump when the Markdown/KaTeX/highlight pipeline or its component markup changes. */
export const MARKDOWN_SNAPSHOT_REVISION = 1;
/** Compiled into every key: a dev snapshot never serves a production window, and KaTeX upgrades miss. */
const REVISION_TAG = `${MARKDOWN_SNAPSHOT_REVISION}:${import.meta.env.DEV ? 'dev' : 'prod'}:${katex.version}`;

/** Short snippets cost less to parse than to look up and serialize. */
const MIN_CHARS = 600;
/** Total HTML kept per window; enough for several long conversations. */
const MAX_TOTAL_CHARS = 8_000_000;
/** A long session scrolls through many replies; only its first captures are worth writing. */
export const MAX_MARKDOWN_SNAPSHOTS_PER_SESSION = 120;

const snapshots = new Map<string, string>();
let totalChars = 0;
const capturesBySession = new Map<string, number>();

/** Claim one of a session's capture slots; false once the session has used its share. */
export function reserveMarkdownSnapshotCapture(sessionId?: string): boolean {
  const id = sessionId ?? '';
  const used = capturesBySession.get(id) ?? 0;
  if (used >= MAX_MARKDOWN_SNAPSHOTS_PER_SESSION) return false;
  capturesBySession.set(id, used + 1);
  return true;
}

/** Two independent 32-bit hashes plus the length: enough to never confuse two messages. */
export function contentHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${text.length.toString(36)}`;
}

/** The parts of the theme that can change the rendered markup or its measured size. */
export function themeSignature(): string {
  const root = document.documentElement;
  const style = root.style;
  return [
    root.className,
    root.dataset.palette ?? '',
    root.dataset.density ?? '',
    style.getPropertyValue('--ui-font-size'),
    style.getPropertyValue('--font-scale'),
    style.getPropertyValue('--content-font-size'),
    style.getPropertyValue('--content-font-scale'),
    style.getPropertyValue('--app-font-sans'),
    style.getPropertyValue('--app-font-mono'),
  ].join('|');
}

/** `null` when this text is too short or still streaming and should simply render. */
export function markdownSnapshotKey(text: string, sessionId?: string, locale?: string): string | null {
  if (text.length < MIN_CHARS) return null;
  return [REVISION_TAG, locale ?? '', themeSignature(), sessionId ?? '', contentHash(text)].join('\u0000');
}

export function getMarkdownSnapshot(key: string | null): string | null {
  if (!key) return null;
  const html = snapshots.get(key);
  if (html === undefined) return null;
  // Refresh LRU order.
  snapshots.delete(key);
  snapshots.set(key, html);
  return html;
}

export function putMarkdownSnapshot(key: string | null, html: string) {
  if (!key || !html || html.length < MIN_CHARS) return;
  const previous = snapshots.get(key);
  if (previous !== undefined) totalChars -= previous.length;
  snapshots.set(key, html);
  totalChars += html.length;
  // Oldest first: the map keeps insertion order and a hit re-inserts.
  for (const [oldKey, oldHtml] of snapshots) {
    if (totalChars <= MAX_TOTAL_CHARS) break;
    snapshots.delete(oldKey);
    totalChars -= oldHtml.length;
  }
}

/** Test seam: the cache is per window and must not leak between tests. */
export function clearMarkdownSnapshots() {
  snapshots.clear();
  totalChars = 0;
  capturesBySession.clear();
}

export const markdownSnapshotStats = () => ({ entries: snapshots.size, chars: totalChars });
