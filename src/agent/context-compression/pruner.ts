// Zero-LLM, outbound-only pruning of old duplicate tool outputs and stale verbose errors.
// The replacements exist only in the request sent to the model: the session file and the
// transcript keep the originals, and a replacement never removes a tool result or its pairing.
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { ContextCompressionSettings } from '@shared/context-compression';
import { createToolSignature, isToolProtected, parseToolArguments } from './patterns';
import { clip, estimateMessageTokens, extractErrorLine, type CompressionMessage } from './summarizer';

export const PRUNED_DUP_MARKER =
  '[context-compression: duplicate tool output pruned — superseded by a newer identical call]';
export const PRUNED_ERR_SUFFIX = '\n[context-compression: verbose stale error output pruned]';
export const MIN_PRUNABLE_CHARS = 240;
export const MIN_ERROR_PRUNABLE_CHARS = 400;

type Language = 'en' | 'zh';
export type ToolResultContent = (TextContent | ImageContent)[];

export interface PruneReplacement {
  /** Index in the full (post-omission) message array. */
  index: number;
  content: ToolResultContent;
  kind: 'dup' | 'error';
  beforeTokens: number;
  afterTokens: number;
}

/** What the persisted checkpoint carries for a pruned message. */
export interface StoredPrune {
  index: number;
  content: ToolResultContent;
}

interface ToolCallInfo {
  name: string;
  parsed: unknown;
  rawArgs?: string;
  assistantTurn: number;
}

interface Candidate {
  index: number;
  message: CompressionMessage;
  content: ToolResultContent;
  text: string;
  chars: number;
  tokens: number;
  isError: boolean;
  assistantTurn: number;
  call?: ToolCallInfo;
}

interface Block {
  type?: unknown;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

function blocksOf(message: CompressionMessage): Block[] {
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }];
  if (!Array.isArray(message.content)) return [];
  return message.content.filter(
    (block): block is Block => typeof block === 'object' && block !== null && !Array.isArray(block),
  );
}

function toolResultContent(message: CompressionMessage): ToolResultContent {
  const value = Array.isArray(message.content) ? message.content : [];
  return value.filter(
    (block): block is TextContent | ImageContent =>
      typeof block === 'object' &&
      block !== null &&
      (block as { type?: unknown }).type !== undefined &&
      ((block as { type?: unknown }).type === 'text' || (block as { type?: unknown }).type === 'image'),
  );
}

function textInfoOf(content: ToolResultContent): { text: string; chars: number } {
  let text = '';
  let chars = 0;
  let first = true;
  for (const block of content) {
    if (block.type !== 'text') continue;
    chars += block.text.length;
    text += first ? block.text : `\n${block.text}`;
    first = false;
  }
  return { text, chars };
}

function isAlreadyPruned(text: string): boolean {
  return text.includes(PRUNED_DUP_MARKER) || text.includes(PRUNED_ERR_SUFFIX);
}

function nonTextBlocks(content: ToolResultContent): ToolResultContent {
  return content.filter((block) => block.type !== 'text');
}

function duplicateContent(content: ToolResultContent): ToolResultContent {
  return [{ type: 'text', text: PRUNED_DUP_MARKER }, ...nonTextBlocks(content)];
}

function errorContent(
  content: ToolResultContent,
  text: string,
  language: Language,
  maxItemChars: number,
): ToolResultContent {
  const line = clip(extractErrorLine(text, language), Math.min(maxItemChars, 240));
  return [{ type: 'text', text: `${line}${PRUNED_ERR_SUFFIX}` }, ...nonTextBlocks(content)];
}

function toolCallInfo(block: Block, assistantTurn: number): ToolCallInfo | undefined {
  if (block.type !== 'toolCall' || typeof block.name !== 'string' || block.name.length === 0) return undefined;
  const rawArgs = typeof block.arguments === 'string' ? block.arguments : undefined;
  return {
    name: block.name,
    parsed: parseToolArguments(block.arguments),
    rawArgs,
    assistantTurn,
  };
}

/**
 * Inspect one model-facing message list and return the replacements that prune old duplicate
 * tool outputs and stale verbose error bodies. Nothing is mutated; callers apply the result
 * only to the outbound request.
 */
export function collectPruneReplacements(
  messages: readonly CompressionMessage[],
  config: Pick<
    ContextCompressionSettings,
    | 'dedup'
    | 'purgeErrors'
    | 'purgeErrorTurns'
    | 'protectedTools'
    | 'protectedFilePatterns'
    | 'tokenEstimate'
    | 'maxItemChars'
  >,
  language: Language,
): PruneReplacement[] {
  let totalAssistantTurns = 0;
  const callsById = new Map<string, ToolCallInfo>();
  const candidates: Candidate[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === 'assistant') {
      totalAssistantTurns += 1;
      for (const block of blocksOf(message)) {
        const call = toolCallInfo(block, totalAssistantTurns);
        if (!call) continue;
        if (typeof block.id === 'string' && block.id.length > 0) callsById.set(block.id, call);
      }
      continue;
    }
    if (message.role !== 'toolResult') continue;
    const content = toolResultContent(message);
    const { text, chars } = textInfoOf(content);
    if (chars === 0 || isAlreadyPruned(text)) continue;
    const call = typeof message.toolCallId === 'string' ? callsById.get(message.toolCallId) : undefined;
    candidates.push({
      index,
      message,
      content,
      text,
      chars,
      tokens: estimateMessageTokens(message, config.tokenEstimate),
      isError: message.isError === true,
      assistantTurn: call?.assistantTurn ?? totalAssistantTurns,
      call,
    });
  }

  const protectedCandidate = (candidate: Candidate): boolean => {
    if (candidate.call) {
      return isToolProtected(
        candidate.call.name,
        candidate.call.parsed,
        config.protectedTools,
        config.protectedFilePatterns,
      );
    }
    return isToolProtected(
      candidate.message.toolName ?? '',
      undefined,
      config.protectedTools,
      config.protectedFilePatterns,
    );
  };

  const actions: PruneReplacement[] = [];
  const dupIndexes = new Set<number>();

  if (config.dedup) {
    const groups = new Map<string, Candidate[]>();
    for (const candidate of candidates) {
      if (candidate.isError || !candidate.call || protectedCandidate(candidate)) continue;
      const key = createToolSignature(candidate.call.name, candidate.call.parsed, candidate.call.rawArgs);
      const group = groups.get(key) ?? [];
      group.push(candidate);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const candidate of group.slice(0, -1)) {
        if (candidate.chars < MIN_PRUNABLE_CHARS) continue;
        const content = duplicateContent(candidate.content);
        const afterTokens = estimateMessageTokens({ ...candidate.message, content }, config.tokenEstimate);
        if (afterTokens >= candidate.tokens) continue;
        dupIndexes.add(candidate.index);
        actions.push({
          index: candidate.index,
          content,
          kind: 'dup',
          beforeTokens: candidate.tokens,
          afterTokens,
        });
      }
    }
  }

  if (config.purgeErrors) {
    for (const candidate of candidates) {
      if (!candidate.isError || dupIndexes.has(candidate.index) || protectedCandidate(candidate)) continue;
      if (totalAssistantTurns - candidate.assistantTurn < config.purgeErrorTurns) continue;
      if (candidate.chars < MIN_ERROR_PRUNABLE_CHARS) continue;
      const content = errorContent(candidate.content, candidate.text, language, config.maxItemChars);
      const afterTokens = estimateMessageTokens({ ...candidate.message, content }, config.tokenEstimate);
      if (afterTokens >= candidate.tokens) continue;
      actions.push({
        index: candidate.index,
        content,
        kind: 'error',
        beforeTokens: candidate.tokens,
        afterTokens,
      });
    }
  }

  return actions;
}

/** Apply stored content replacements to a slice that starts at `offset` in the base message list. */
export function applyPruneReplacements<T extends CompressionMessage>(
  messages: readonly T[],
  replacements: readonly StoredPrune[],
  offset: number,
): T[] {
  if (replacements.length === 0) return [...messages];
  const byIndex = new Map<number, ToolResultContent>();
  for (const replacement of replacements) {
    const relative = replacement.index - offset;
    if (relative < 0 || relative >= messages.length) continue;
    byIndex.set(relative, replacement.content);
  }
  if (byIndex.size === 0) return [...messages];
  return messages.map((message, index) => {
    const content = byIndex.get(index);
    if (!content) return message;
    return {
      ...message,
      content: content.map((block) => ({ ...block })),
    } as T;
  });
}
