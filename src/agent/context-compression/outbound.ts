// Model-only context compression. The state below describes a checkpoint and pruning edits
// that are applied to the message list before a provider request, never to the pi session or
// its transcript. Keeping the checkpoint stable between compressions is what keeps the
// provider's prompt cache warm; rewriting it on every request would invalidate the cache.
import type { ContextEvent } from '@earendil-works/pi-coding-agent';
import { applyPruneReplacements, type StoredPrune, type ToolResultContent } from './pruner';
import { estimateTextTokens, type CompressionMessage } from './summarizer';

export type OutboundMessage = ContextEvent['messages'][number];

/** Custom session entry that stores the latest checkpoint. It does not participate in context. */
export const CONTEXT_COMPRESSION_ENTRY_TYPE = 'pi-studio-context-compression';
export const CONTEXT_COMPRESSION_STATE_VERSION = 1;
/** Hidden custom message used only to let an overflow retry pass pi's boundary check. */
export const CONTEXT_CONTINUATION_TYPE = 'pi-studio-context-continuation';

/** A small structural identity for a message, kept in the checkpoint for validation. */
export interface MessageAnchor {
  role?: string;
  timestamp?: number;
  stopReason?: string;
  errorMessage?: string;
  textLength?: number;
}

/** Everything needed to build the next outbound request from the full transcript. */
export interface StoredCompressionState {
  version: 1;
  /** Number of leading messages (after exclusions) replaced by `summary`; 0 with no summary. */
  prefixCount: number;
  summary?: string;
  summaryTimestamp?: number;
  /** Assistant messages in the filtered base at the time this state was committed. */
  assistantCount: number;
  /** Outbound-only replacements of retained tool results, keyed by the filtered base index. */
  prunes: StoredPrune[];
  /** Failed attempts that stay in the transcript but are never sent to the model again. */
  omissions: MessageAnchor[];
  /** Anchor of the last message consumed by the summary, when `prefixCount` is non-zero. */
  prefixAnchor?: MessageAnchor;
}

const IMAGE_TOKEN_ESTIMATE = 1200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function contentBlocks(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord);
}

function contentTokens(value: unknown, mode: 'cjk' | 'ascii'): number {
  if (typeof value === 'string') return estimateTextTokens(value, mode);
  let tokens = 0;
  for (const block of contentBlocks(value)) {
    if (block.type === 'text' && typeof block.text === 'string') {
      tokens += estimateTextTokens(block.text, mode);
    } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
      tokens += estimateTextTokens(block.thinking, mode);
    } else if (block.type === 'toolCall') {
      const args = block.arguments;
      tokens += estimateTextTokens(typeof args === 'string' ? args : JSON.stringify(args ?? {}), mode);
    } else if (block.type === 'image') {
      tokens += IMAGE_TOKEN_ESTIMATE;
    }
  }
  return tokens;
}

function contentTextLength(value: unknown): number {
  if (typeof value === 'string') return value.length;
  let length = 0;
  for (const block of contentBlocks(value)) {
    if (block.type === 'text' && typeof block.text === 'string') length += block.text.length;
    else if (block.type === 'thinking' && typeof block.thinking === 'string') length += block.thinking.length;
    else if (block.type === 'toolCall') {
      const args = block.arguments;
      length += (typeof args === 'string' ? args : JSON.stringify(args ?? {})).length;
    }
  }
  return length;
}

/** Token estimate for one message, used only to choose a cache-friendly cut. */
export function estimateOutboundMessageTokens(message: CompressionMessage, mode: 'cjk' | 'ascii' = 'cjk'): number {
  switch (message.role) {
    case 'bashExecution': {
      if (message.excludeFromContext === true) return 0;
      const command = typeof message.command === 'string' ? message.command : '';
      const output = typeof message.output === 'string' ? message.output : '';
      return estimateTextTokens(`${command}\n${output}`, mode);
    }
    case 'branchSummary':
    case 'compactionSummary': {
      return estimateTextTokens(typeof message.summary === 'string' ? message.summary : '', mode);
    }
    case 'system': {
      let tokens = contentTokens(message.content, mode);
      const sections = message.sections;
      if (isRecord(sections)) {
        for (const section of Object.values(sections)) {
          if (typeof section === 'string') tokens += estimateTextTokens(section, mode);
        }
      }
      if (message.toolsAdded !== undefined) {
        tokens += estimateTextTokens(JSON.stringify(message.toolsAdded), mode);
      }
      return tokens;
    }
    default: {
      // Assistant content includes text, thinking and tool-call arguments; the same walker
      // covers user content, custom content and tool results.
      return contentTokens(message.content, mode);
    }
  }
}

function messageTextLength(message: CompressionMessage): number {
  if (message.role === 'bashExecution') {
    const command = typeof message.command === 'string' ? message.command : '';
    const output = typeof message.output === 'string' ? message.output : '';
    return command.length + output.length;
  }
  if (message.role === 'branchSummary' || message.role === 'compactionSummary') {
    return typeof message.summary === 'string' ? message.summary.length : 0;
  }
  return contentTextLength(message.content);
}

/** A compact, stable identity for one message. */
export function anchorOf(message: CompressionMessage): MessageAnchor {
  return {
    role: typeof message.role === 'string' ? message.role : undefined,
    timestamp: typeof message.timestamp === 'number' ? message.timestamp : undefined,
    stopReason: typeof message.stopReason === 'string' ? message.stopReason : undefined,
    errorMessage: typeof message.errorMessage === 'string' ? message.errorMessage : undefined,
    textLength: messageTextLength(message),
  };
}

export function anchorMatches(anchor: MessageAnchor, message: CompressionMessage): boolean {
  if (anchor.role !== undefined && anchor.role !== message.role) return false;
  if (anchor.timestamp !== undefined && anchor.timestamp !== message.timestamp) return false;
  if (anchor.stopReason !== undefined && anchor.stopReason !== message.stopReason) return false;
  if (anchor.errorMessage !== undefined && anchor.errorMessage !== message.errorMessage) return false;
  if (anchor.textLength !== undefined && anchor.textLength !== messageTextLength(message)) return false;
  return true;
}

/** True for the hidden continuation marker; it must never reach the model. */
export function isContinuationMarker(message: CompressionMessage): boolean {
  return message.role === 'custom' && message.customType === CONTEXT_CONTINUATION_TYPE;
}

/** Mirror pi's convertToLlm filter: what actually reaches the model from a session message list. */
export function isModelContextMessage(message: CompressionMessage): boolean {
  if (message.role === 'system') return false;
  if (message.role === 'bashExecution' && message.excludeFromContext === true) return false;
  if (isContinuationMarker(message)) return false;
  return true;
}

/** Drop messages that were deliberately kept out of the model's context (failed attempts). */
export function filterOmittedMessages<T extends CompressionMessage>(
  messages: readonly T[],
  omissions: readonly MessageAnchor[],
): T[] {
  if (omissions.length === 0) return [...messages];
  return messages.filter((message) => !omissions.some((anchor) => anchorMatches(anchor, message)));
}

function isCutPointMessage(message: CompressionMessage): boolean {
  switch (message.role) {
    case 'user':
    case 'assistant':
    case 'bashExecution':
    case 'custom':
    case 'branchSummary':
    case 'compactionSummary':
      return true;
    default:
      return false;
  }
}

/**
 * Pick the first kept message index for a compression, paralleling pi's cut algorithm but
 * working on a provider-facing message list. The cut is always at a user-like or assistant
 * message, so a kept tool result never loses the assistant tool call that produced it.
 */
export function findCutIndex(
  messages: readonly CompressionMessage[],
  startIndex: number,
  keepRecentTokens: number,
  mode: 'cjk' | 'ascii',
): number {
  const cutPoints: number[] = [];
  for (let index = startIndex; index < messages.length; index += 1) {
    if (isCutPointMessage(messages[index])) cutPoints.push(index);
  }
  if (cutPoints.length === 0) return startIndex;

  let cutIndex = startIndex;
  let accumulated = 0;
  for (let index = messages.length - 1; index >= startIndex; index -= 1) {
    const tokens = estimateOutboundMessageTokens(messages[index], mode);
    if (tokens === 0) continue;
    accumulated += tokens;
    if (accumulated >= keepRecentTokens) {
      cutIndex = cutPoints.find((candidate) => candidate >= index) ?? cutPoints[cutPoints.length - 1];
      break;
    }
  }
  return cutIndex;
}

export function assistantCountOf(messages: readonly CompressionMessage[]): number {
  let count = 0;
  for (const message of messages) if (message.role === 'assistant') count += 1;
  return count;
}

export function messagesTokens(messages: readonly CompressionMessage[], mode: 'cjk' | 'ascii'): number {
  return messages.reduce((total, message) => total + estimateOutboundMessageTokens(message, mode), 0);
}

function isAnchor(value: unknown): value is MessageAnchor {
  if (!isRecord(value)) return false;
  for (const key of ['role', 'stopReason', 'errorMessage'] as const) {
    if (value[key] !== undefined && typeof value[key] !== 'string') return false;
  }
  if (value.timestamp !== undefined && (typeof value.timestamp !== 'number' || !Number.isFinite(value.timestamp))) {
    return false;
  }
  if (value.textLength !== undefined && (typeof value.textLength !== 'number' || !Number.isFinite(value.textLength))) {
    return false;
  }
  return true;
}

function isPruneContent(value: unknown): value is ToolResultContent {
  if (!Array.isArray(value)) return false;
  for (const block of value) {
    if (!isRecord(block)) return false;
    if (block.type === 'text') {
      if (typeof block.text !== 'string') return false;
    } else if (block.type === 'image') {
      if (typeof block.data !== 'string' || typeof block.mimeType !== 'string') return false;
    } else {
      return false;
    }
  }
  return true;
}

function isStoredPrune(value: unknown): value is StoredPrune {
  return (
    isRecord(value) &&
    typeof value.index === 'number' &&
    Number.isInteger(value.index) &&
    value.index >= 0 &&
    isPruneContent(value.content)
  );
}

/** Defensive read for state entries written by this or an older build. */
export function normalizeStoredState(raw: unknown): StoredCompressionState | undefined {
  if (!isRecord(raw) || raw.version !== CONTEXT_COMPRESSION_STATE_VERSION) return undefined;
  const prefixCount = raw.prefixCount;
  if (typeof prefixCount !== 'number' || !Number.isInteger(prefixCount) || prefixCount < 0) return undefined;
  const assistantCount = raw.assistantCount;
  if (typeof assistantCount !== 'number' || !Number.isInteger(assistantCount) || assistantCount < 0) return undefined;

  const rawPrunes = raw.prunes;
  if (!Array.isArray(rawPrunes) || !rawPrunes.every(isStoredPrune)) return undefined;
  const prunes = rawPrunes as StoredPrune[];

  const rawOmissions = raw.omissions;
  if (!Array.isArray(rawOmissions) || !rawOmissions.every(isAnchor)) return undefined;
  const omissions = rawOmissions as MessageAnchor[];

  const rawPrefixAnchor = raw.prefixAnchor;
  let prefixAnchor: MessageAnchor | undefined;
  if (rawPrefixAnchor !== undefined) {
    if (!isAnchor(rawPrefixAnchor)) return undefined;
    prefixAnchor = { ...rawPrefixAnchor };
  }

  const rawSummary = raw.summary;
  let summary: string | undefined;
  let summaryTimestamp: number | undefined;
  if (rawSummary === undefined) {
    if (prefixCount !== 0 || raw.summaryTimestamp !== undefined) return undefined;
  } else {
    if (typeof rawSummary !== 'string' || rawSummary.length === 0) return undefined;
    if (prefixCount === 0) return undefined;
    if (typeof raw.summaryTimestamp !== 'number' || !Number.isFinite(raw.summaryTimestamp)) return undefined;
    if (prefixAnchor === undefined) return undefined;
    summary = rawSummary;
    summaryTimestamp = raw.summaryTimestamp;
  }
  if (prunes.some((prune) => prune.index < prefixCount)) return undefined;

  return {
    version: 1,
    prefixCount,
    ...(summary !== undefined ? { summary } : {}),
    ...(summaryTimestamp !== undefined ? { summaryTimestamp } : {}),
    assistantCount,
    prunes: prunes.map((prune) => ({ index: prune.index, content: prune.content })),
    omissions: omissions.map((anchor) => ({ ...anchor })),
    ...(prefixAnchor ? { prefixAnchor } : {}),
  };
}

/** Whether indexes in a stored state still address the current filtered base. */
export function stateMatchesBase(state: StoredCompressionState, filteredBase: readonly CompressionMessage[]): boolean {
  if (state.prefixCount > filteredBase.length) return false;
  if (state.prefixCount > 0) {
    if (!state.prefixAnchor) return false;
    if (!anchorMatches(state.prefixAnchor, filteredBase[state.prefixCount - 1])) return false;
  }
  if (state.prunes.some((prune) => prune.index < state.prefixCount || prune.index >= filteredBase.length)) {
    return false;
  }
  return true;
}

/**
 * Build the provider-facing message list from a base whose omitted messages have already been
 * removed. The summary and timestamp stay byte-for-byte stable between compressions.
 */
export function renderOutboundMessages(
  filteredBase: readonly CompressionMessage[],
  state: StoredCompressionState | undefined,
): OutboundMessage[] {
  if (!state) {
    return [...filteredBase] as unknown as OutboundMessage[];
  }
  if (!state.summary) {
    return applyPruneReplacements(filteredBase, state.prunes, 0) as unknown as OutboundMessage[];
  }
  const summary = {
    role: 'compactionSummary',
    summary: state.summary,
    tokensBefore: 0,
    timestamp: state.summaryTimestamp ?? 0,
  };
  const tail = filteredBase.slice(state.prefixCount);
  const kept = applyPruneReplacements(tail, state.prunes, state.prefixCount);
  return [summary, ...kept] as unknown as OutboundMessage[];
}
