// Helpers that read what compaction and idle context rebuilds hid from a pi session's
// model context, without deleting anything from the session file.
import {
  getLatestCompactionEntry,
  sessionEntryToContextMessages,
  type SessionManager,
} from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@shared/protocol';
import { HANDOFF_CUSTOM_TYPE } from '@shared/idle-reset';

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
