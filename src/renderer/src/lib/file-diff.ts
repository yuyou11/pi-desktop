// A file's change as the diff viewer wants it (kept apart from lib/diff so that stays DOM-free).
import { parseDiffFromFile, type FileDiffMetadata } from '@pierre/diffs';
import { fingerprint } from './diff';

const DIFF_CACHE_LIMIT = 1000;
const diffCache = new Map<string, FileDiffMetadata>();

/** A file's diff for the viewer, remembered by content so a refresh that changed nothing re-parses nothing. */
export function fileDiffOf(path: string, before: string | null, after: string | null): FileDiffMetadata {
  const key = `${path}\0${fingerprint(before)}\0${fingerprint(after)}`;
  const hit = diffCache.get(key);
  if (hit) return hit;
  const side = (contents: string | null, tag: string) =>
    contents === null ? null : { name: path, contents, cacheKey: `${key}:${tag}` };
  const diff = parseDiffFromFile(side(before, 'old'), side(after, 'new'));
  // The parser only sets a cache key when both sides exist. Additions and deletions need versions too.
  diff.cacheKey ??= key;
  if (diffCache.size >= DIFF_CACHE_LIMIT) {
    const oldest = diffCache.keys().next();
    if (!oldest.done) diffCache.delete(oldest.value);
  }
  diffCache.set(key, diff);
  return diff;
}
