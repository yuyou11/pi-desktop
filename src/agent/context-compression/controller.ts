// Per-session controller for model-only context compression. It listens to pi's session events,
// keeps one stable checkpoint (so prompt caches stay warm between compressions), and exposes a
// manual entry point for the app's “Compact now” action. No method ever writes a compaction or
// context-edit entry: the transcript and the model context only separate at request time.
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai';
import type {
  AgentBeforeSettleEvent,
  AgentBeforeSettleEventResult,
  CustomMessageEntryDraft,
  CacheWarmingDecisionEventResult,
  ContextEvent,
  ContextEventResult,
  ContextUsage,
  ExtensionContext,
  SessionEntry,
  TurnEndEvent,
} from '@earendil-works/pi-coding-agent';
import type { ContextCompressionMarker, ContextCompressionSettings } from '@shared/context-compression';
import { CONTEXT_COMPRESSION_MARKER_TYPE, resolveCompressionLanguage } from '@shared/context-compression';
import { activeLocale, tr } from '@shared/i18n/runtime';
import { PEER_HINTS_CUSTOM_TYPE } from '@shared/peer-hints';
import { collectPruneReplacements, type StoredPrune } from './pruner';
import { summarizeDeterministically, type CompressionMessage, type ResolvedCompressionConfig } from './summarizer';
import {
  anchorMatches,
  anchorOf,
  assistantCountOf,
  CONTEXT_COMPRESSION_ENTRY_TYPE,
  CONTEXT_COMPRESSION_STATE_VERSION,
  CONTEXT_CONTINUATION_TYPE,
  filterOmittedMessages,
  findCutIndex,
  isModelContextMessage,
  messagesTokens,
  normalizeStoredState,
  renderOutboundMessages,
  stateMatchesBase,
  type OutboundMessage,
  type StoredCompressionState,
} from './outbound';

/** dsh-dcp's recency gate for model switches. */
const MODEL_SWITCH_MIN_ROUNDS = 10;

type CompressionReason = 'pressure' | 'round' | 'model-switch' | 'manual' | 'overflow';

export interface CompactNowResult {
  tokensBefore: number;
  estimatedTokensAfter: number;
  contextWindow: number;
  changed: boolean;
  /** The transcript line this pass produced, when the context actually changed. */
  marker?: ContextCompressionMarker;
}

export interface ContextCompressionHandle {
  compactNow(instructions?: string): CompactNowResult;
}

export interface OutboundCompressionDeps {
  getConfig: () => ContextCompressionSettings;
  /** Persist extension state in the session without touching its model context. */
  appendEntry: (customType: string, data?: unknown) => void;
  /** A compression changed the next request: show one line in the transcript. */
  onCompressed?: (marker: ContextCompressionMarker) => void;
}

interface ResolvedBase {
  state: StoredCompressionState | undefined;
  filteredBase: CompressionMessage[];
}

interface PlanResult {
  state?: StoredCompressionState;
  changed: boolean;
  summaryChanged: boolean;
  pruneChanged: boolean;
  marker?: ContextCompressionMarker;
}

function modelKey(model?: { provider?: string; id?: string }): string | undefined {
  return model?.provider && model.id ? `${model.provider}/${model.id}` : undefined;
}

function isPeerHintMessage(message: CompressionMessage): boolean {
  return message.role === 'custom' && message.customType === PEER_HINTS_CUSTOM_TYPE;
}

/** Reapply per-request peer hints in their original place, after the compression transform. */
function insertPeerHints(messages: OutboundMessage[], hints: CompressionMessage[]): OutboundMessage[] {
  if (hints.length === 0) return messages;
  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') {
      lastUser = index;
      break;
    }
  }
  if (lastUser < 0) return messages;
  return [...messages.slice(0, lastUser), ...(hints as unknown as OutboundMessage[]), ...messages.slice(lastUser)];
}

export class OutboundCompressionController implements ContextCompressionHandle {
  private state: StoredCompressionState | undefined;
  private stateLoaded = false;
  private rounds = 0;
  private lastModelUsed: string | undefined;
  private lastCtx: ExtensionContext | undefined;
  private overflowRetryPending = false;
  private overflowContinue = false;
  private overflowRecoveryAttempted = false;
  private stopWarming = false;

  constructor(private readonly deps: OutboundCompressionDeps) {}

  private resolvedConfig(): ResolvedCompressionConfig {
    const cfg = this.deps.getConfig();
    return { ...cfg, language: resolveCompressionLanguage(cfg.language, activeLocale()) };
  }

  private baseFromProjection(ctx: ExtensionContext): CompressionMessage[] {
    const messages = ctx.sessionManager.buildSessionProjection().messages as unknown as CompressionMessage[];
    return messages.filter((message) => isModelContextMessage(message) && !isPeerHintMessage(message));
  }

  private currentBranchEntry(ctx: ExtensionContext): { index: number; entry: SessionEntry } | undefined {
    const branch = ctx.sessionManager.getBranch();
    for (let index = branch.length - 1; index >= 0; index -= 1) {
      const entry = branch[index];
      if (entry.type === 'custom' && entry.customType === CONTEXT_COMPRESSION_ENTRY_TYPE) return { index, entry };
    }
    return undefined;
  }

  /** A context edit, compaction or branch summary after the state entry makes its indexes stale. */
  private branchInvalidatesState(ctx: ExtensionContext): boolean {
    if (!this.state) return false;
    const branch = ctx.sessionManager.getBranch();
    const located = this.currentBranchEntry(ctx);
    if (!located) return true;
    for (let index = located.index + 1; index < branch.length; index += 1) {
      const type = branch[index].type;
      if (type === 'context_edit' || type === 'compaction' || type === 'branch_summary') return true;
    }
    return false;
  }

  private loadState(ctx: ExtensionContext): StoredCompressionState | undefined {
    const branch = ctx.sessionManager.getBranch();
    let located: { index: number; entry: SessionEntry } | undefined;
    for (let index = branch.length - 1; index >= 0; index -= 1) {
      const entry = branch[index];
      if (entry.type === 'custom' && entry.customType === CONTEXT_COMPRESSION_ENTRY_TYPE) {
        located = { index, entry };
        break;
      }
    }
    if (!located) return undefined;
    for (let index = located.index + 1; index < branch.length; index += 1) {
      const type = branch[index].type;
      if (type === 'context_edit' || type === 'compaction' || type === 'branch_summary') return undefined;
    }
    const state = normalizeStoredState(located.entry.type === 'custom' ? located.entry.data : undefined);
    if (!state) return undefined;
    const filtered = filterOmittedMessages(this.baseFromProjection(ctx), state.omissions);
    return stateMatchesBase(state, filtered) ? state : undefined;
  }

  private resolveBase(ctx: ExtensionContext, messages: CompressionMessage[]): ResolvedBase {
    if (!this.stateLoaded) {
      this.state = this.loadState(ctx);
      this.stateLoaded = true;
    }
    let state = this.state;
    if (state && this.branchInvalidatesState(ctx)) state = undefined;
    let filteredBase = state ? filterOmittedMessages(messages, state.omissions) : [...messages];
    if (state && !stateMatchesBase(state, filteredBase)) {
      state = undefined;
      filteredBase = [...messages];
    }
    this.state = state;
    return { state, filteredBase };
  }

  private writeState(state: StoredCompressionState): void {
    this.state = state;
    this.stateLoaded = true;
    try {
      this.deps.appendEntry(CONTEXT_COMPRESSION_ENTRY_TYPE, state);
    } catch {
      // The request still uses the in-memory state. Persistence is best-effort for this turn.
    }
  }

  private rememberState(state: StoredCompressionState): void {
    this.state = state;
    this.stateLoaded = true;
  }

  onSessionStart(ctx: ExtensionContext): void {
    this.lastCtx = ctx;
    this.stateLoaded = false;
    this.state = undefined;
    this.rounds = 0;
    this.lastModelUsed = modelKey(ctx.model);
    this.overflowRetryPending = false;
    this.overflowContinue = false;
    this.overflowRecoveryAttempted = false;
    this.stopWarming = false;
  }

  onSessionTree(ctx: ExtensionContext): void {
    this.lastCtx = ctx;
    this.stateLoaded = false;
    this.state = undefined;
    this.rounds = 0;
    this.lastModelUsed = modelKey(ctx.model);
    this.overflowRetryPending = false;
    this.overflowContinue = false;
    this.overflowRecoveryAttempted = false;
    this.stopWarming = false;
  }

  onSessionShutdown(): void {
    this.lastCtx = undefined;
  }

  onBeforeAgentStart(ctx: ExtensionContext): void {
    this.lastCtx = ctx;
  }

  onAgentSettled(ctx: ExtensionContext): void {
    this.lastCtx = ctx;
    this.overflowContinue = false;
  }

  onCacheWarmingDecision(): CacheWarmingDecisionEventResult | undefined {
    return this.stopWarming ? { action: 'stop' } : undefined;
  }

  /** Manual compression: apply the next checkpoint immediately for the next request. */
  compactNow(_instructions?: string): CompactNowResult {
    const ctx = this.lastCtx;
    if (!ctx) throw new Error(tr('ag.contextCompression.unavailable'));
    const cfg = this.resolvedConfig();
    const rawBase = this.baseFromProjection(ctx);
    const { state, filteredBase } = this.resolveBase(ctx, rawBase);
    const usage = ctx.getContextUsage();
    const beforeOutbound = renderOutboundMessages(filteredBase, state);
    const beforeMessages = messagesTokens(beforeOutbound as unknown as CompressionMessage[], cfg.tokenEstimate);
    const tokensBefore = usage?.tokens ?? beforeMessages;
    const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
    const plan = this.planCompression(filteredBase, state, 'manual', cfg, usage, contextWindow);
    if (plan.state) this.writeState(plan.state);
    if (plan.marker) this.recordMarker(plan.marker);
    this.rounds = 0;
    this.stopWarming = this.stopWarming || plan.changed;
    const afterOutbound = renderOutboundMessages(filteredBase, this.state);
    const afterMessages = messagesTokens(afterOutbound as unknown as CompressionMessage[], cfg.tokenEstimate);
    const estimatedTokensAfter =
      usage?.tokens != null ? Math.max(0, usage.tokens - (beforeMessages - afterMessages)) : afterMessages;
    return {
      tokensBefore,
      estimatedTokensAfter,
      contextWindow,
      changed: plan.changed,
      ...(plan.marker ? { marker: plan.marker } : {}),
    };
  }

  /** Record a compression in the session for replay, and tell the live view right away. */
  private recordMarker(marker: ContextCompressionMarker): void {
    try {
      this.deps.appendEntry(CONTEXT_COMPRESSION_MARKER_TYPE, marker);
    } catch {
      // Persistence is best-effort; this turn still shows and applies the checkpoint.
    }
    this.deps.onCompressed?.(marker);
  }

  onContext(event: ContextEvent, ctx: ExtensionContext): ContextEventResult {
    this.lastCtx = ctx;
    this.stopWarming = false;
    this.overflowContinue = false;
    const cfg = this.resolvedConfig();
    const eventBase = (event.messages as unknown as CompressionMessage[]).filter((message) =>
      isModelContextMessage(message),
    );
    const peerHints = eventBase.filter(isPeerHintMessage);
    const rawBase = eventBase.filter((message) => !isPeerHintMessage(message));
    const { state, filteredBase } = this.resolveBase(ctx, rawBase);
    const usage = ctx.getContextUsage();
    let reason: CompressionReason | undefined;
    const currentModel = modelKey(ctx.model);
    const fromModel = this.lastModelUsed;
    const switched = Boolean(fromModel && currentModel && fromModel !== currentModel);

    if (fromModel && currentModel && switched && cfg.modelSwitch !== 'off') {
      // dsh-dcp downgrades an auto model-switch action to a notice when automatic compression is off.
      const mode = cfg.modelSwitch === 'auto' && !cfg.auto ? 'notice' : cfg.modelSwitch;
      const roundsOk = this.rounds >= MODEL_SWITCH_MIN_ROUNDS;
      const tokensOk =
        cfg.modelSwitchMinTokens <= 0 || usage?.tokens == null || usage.tokens >= cfg.modelSwitchMinTokens;
      if (roundsOk && tokensOk) {
        if (mode === 'notice') {
          ctx.ui.notify(tr('ag.contextCompression.modelSwitchNotice', { from: fromModel, to: currentModel }));
        } else if (mode === 'auto') {
          reason = 'model-switch';
        }
      }
    }

    if (this.overflowRetryPending) {
      reason = 'overflow';
    } else if (!reason && cfg.auto) {
      if (cfg.roundInterval > 0 && this.rounds >= cfg.roundInterval) reason = 'round';
      if (
        !reason &&
        usage &&
        usage.tokens !== null &&
        usage.contextWindow > 0 &&
        this.isUsageFresh(filteredBase, state) &&
        usage.tokens >= usage.contextWindow * cfg.thresholdRatio
      ) {
        reason = 'pressure';
      }
    }
    this.overflowRetryPending = false;

    if (reason) {
      const plan = this.planCompression(
        filteredBase,
        state,
        reason,
        cfg,
        usage,
        usage?.contextWindow ?? ctx.model?.contextWindow ?? 0,
      );
      if (plan.changed && plan.state) this.writeState(plan.state);
      if (plan.marker) this.recordMarker(plan.marker);
      if (reason === 'round' || reason === 'manual' || plan.changed) {
        this.rounds = 0;
      }
    }

    this.lastModelUsed = currentModel ?? this.lastModelUsed;
    const rendered = renderOutboundMessages(filteredBase, this.state);
    return { messages: peerHints.length > 0 ? insertPeerHints(rendered, peerHints) : rendered };
  }

  private isUsageFresh(base: CompressionMessage[], state: StoredCompressionState | undefined): boolean {
    if (!state) return true;
    return assistantCountOf(base) > state.assistantCount;
  }

  private planCompression(
    filteredBase: CompressionMessage[],
    state: StoredCompressionState | undefined,
    reason: CompressionReason,
    cfg: ResolvedCompressionConfig,
    usage: ContextUsage | undefined,
    contextWindow: number,
  ): PlanResult {
    const previous = state;
    const prefixCount = previous?.prefixCount ?? 0;
    if (prefixCount > filteredBase.length) return { changed: false, summaryChanged: false, pruneChanged: false };
    const mode = cfg.tokenEstimate;
    const oldPrunes = previous?.prunes ?? [];
    let nextPrunes: StoredPrune[] = [...oldPrunes];
    let prunesChanged = false;

    if (cfg.pruneBeforeCompact && (cfg.dedup || cfg.purgeErrors)) {
      const actions = collectPruneReplacements(filteredBase, cfg, cfg.language);
      for (const action of actions) {
        if (action.index < prefixCount) continue;
        if (nextPrunes.some((prune) => prune.index === action.index)) continue;
        nextPrunes.push({ index: action.index, content: action.content });
        prunesChanged = true;
      }
    }

    const keepRecentTokens = Math.max(0, Math.floor(contextWindow * cfg.retainRatio));
    const cut = findCutIndex(filteredBase, prefixCount, keepRecentTokens, mode);

    // Pruning alone can satisfy a pressure/overflow trigger. It changes only the request prefix
    // once, not every request, so the cache is rewritten at this boundary and then stays stable.
    if (
      (reason === 'pressure' || reason === 'overflow') &&
      prunesChanged &&
      usage?.tokens != null &&
      usage.contextWindow > 0
    ) {
      const before = messagesTokens(
        filteredBase
          .slice(prefixCount)
          .map((message, index) => this.withPrune(message, oldPrunes, prefixCount + index)),
        mode,
      );
      const after = messagesTokens(
        filteredBase
          .slice(prefixCount)
          .map((message, index) => this.withPrune(message, nextPrunes, prefixCount + index)),
        mode,
      );
      const estimatedAfter = usage.tokens - (before - after);
      if (estimatedAfter < usage.contextWindow * cfg.thresholdRatio) {
        const prunedState: StoredCompressionState = {
          ...(previous ?? { version: 1 as const, prefixCount: 0, assistantCount: 0, prunes: [], omissions: [] }),
          assistantCount: assistantCountOf(filteredBase),
          prunes: nextPrunes.filter((prune) => prune.index >= prefixCount),
        };
        return {
          state: prunedState,
          changed: true,
          summaryChanged: false,
          pruneChanged: true,
          marker: this.pruneMarker(oldPrunes, nextPrunes, before - after, prunedState.summary),
        };
      }
    }

    if (cut > prefixCount) {
      const summary = summarizeDeterministically(
        {
          messages: filteredBase.slice(prefixCount, cut),
          previousSummary: previous?.summary,
        },
        cfg,
      );
      const nextState: StoredCompressionState = {
        ...(previous ?? { version: 1 as const, prefixCount: 0, assistantCount: 0, prunes: [], omissions: [] }),
        prefixCount: cut,
        summary,
        summaryTimestamp: Date.now(),
        assistantCount: assistantCountOf(filteredBase),
        prunes: nextPrunes.filter((prune) => prune.index >= cut),
        prefixAnchor: anchorOf(filteredBase[cut - 1]),
      };
      return {
        state: nextState,
        changed: true,
        summaryChanged: true,
        pruneChanged: prunesChanged,
        marker: {
          summary,
          messages: cut - prefixCount,
          tokens: messagesTokens(filteredBase.slice(prefixCount, cut), mode),
          at: Date.now(),
        },
      };
    }

    if (prunesChanged) {
      const before = this.prunedTokens(filteredBase, oldPrunes, prefixCount, mode);
      const after = this.prunedTokens(filteredBase, nextPrunes, prefixCount, mode);
      const prunedState: StoredCompressionState = {
        ...(previous ?? { version: 1 as const, prefixCount: 0, assistantCount: 0, prunes: [], omissions: [] }),
        assistantCount: assistantCountOf(filteredBase),
        prunes: nextPrunes.filter((prune) => prune.index >= prefixCount),
      };
      return {
        state: prunedState,
        changed: true,
        summaryChanged: false,
        pruneChanged: true,
        marker: this.pruneMarker(oldPrunes, nextPrunes, before - after, prunedState.summary),
      };
    }

    return { changed: false, summaryChanged: false, pruneChanged: false };
  }

  /** Tokens of the retained suffix after applying one set of prune replacements. */
  private prunedTokens(
    filteredBase: CompressionMessage[],
    prunes: StoredPrune[],
    from: number,
    mode: 'cjk' | 'ascii',
  ): number {
    return messagesTokens(
      filteredBase.slice(from).map((message, index) => this.withPrune(message, prunes, from + index)),
      mode,
    );
  }

  /** The marker for a pass that only pruned old tool output. */
  private pruneMarker(
    oldPrunes: StoredPrune[],
    nextPrunes: StoredPrune[],
    tokensSaved: number,
    summary: string | undefined,
  ): ContextCompressionMarker {
    const before = new Set(oldPrunes.map((prune) => prune.index));
    const changed = new Set(nextPrunes.filter((prune) => !before.has(prune.index)).map((prune) => prune.index));
    return {
      summary: summary ?? '',
      messages: changed.size,
      tokens: Math.max(0, tokensSaved),
      at: Date.now(),
    };
  }

  /** Apply one stored prune to a message, matching the outbound renderer's semantics. */
  private withPrune(message: CompressionMessage, prunes: StoredPrune[], index: number): CompressionMessage {
    const prune = prunes.find((candidate) => candidate.index === index);
    if (!prune) return message;
    return { ...message, content: prune.content.map((block) => ({ ...block })) };
  }

  onTurnEnd(event: TurnEndEvent, ctx: ExtensionContext): StoredCompressionState | undefined {
    this.lastCtx = ctx;
    this.rounds += 1;
    const message = event.message as AssistantMessage;
    if (message.role !== 'assistant') return undefined;
    if (message.stopReason !== 'error' && message.stopReason !== 'length') {
      this.overflowRecoveryAttempted = false;
    }
    const cfg = this.resolvedConfig();
    if (!cfg.auto) return undefined;
    const contextWindow = ctx.model?.contextWindow ?? 0;
    const isOverflow = isContextOverflow(message, contextWindow);
    const retryable =
      message.stopReason === 'error'
        ? isOverflow
        : message.stopReason === 'length'
          ? isOverflow || isRecoverableLength(message, ctx.model?.maxTokens ?? 0)
          : false;
    if (!retryable) return undefined;

    const base = (event.context.contextMessages as unknown as CompressionMessage[]).filter(
      (item) => isModelContextMessage(item) && !isPeerHintMessage(item),
    );
    const prior = this.state;
    const compressed = message as unknown as CompressionMessage;
    const anchor = anchorOf(compressed);
    const known = prior?.omissions.some((item) => anchorMatches(item, compressed)) ?? false;
    const omissions = known ? (prior?.omissions ?? []) : [...(prior?.omissions ?? []), anchor];
    const filtered = filterOmittedMessages(base, omissions);
    const next: StoredCompressionState = {
      ...(prior ?? {
        version: CONTEXT_COMPRESSION_STATE_VERSION,
        prefixCount: 0,
        assistantCount: 0,
        prunes: [],
        omissions: [],
      }),
      assistantCount: assistantCountOf(filtered),
      omissions,
    };
    if (prior && !stateMatchesBase(prior, filtered)) {
      // The state had already gone stale; start a fresh omission-only state rather than keep
      // indexes that might point at the wrong messages.
      this.state = {
        version: CONTEXT_COMPRESSION_STATE_VERSION,
        prefixCount: 0,
        assistantCount: assistantCountOf(filtered),
        prunes: [],
        omissions,
      };
      this.stateLoaded = true;
      this.stopWarming = true;
      this.overflowRetryPending = true;
      this.overflowContinue = !this.overflowRecoveryAttempted;
      if (this.overflowContinue) this.overflowRecoveryAttempted = true;
      return this.state;
    }
    this.rememberState(next);
    this.stopWarming = true;
    this.overflowRetryPending = true;
    this.overflowContinue = !this.overflowRecoveryAttempted;
    if (this.overflowContinue) this.overflowRecoveryAttempted = true;
    return next;
  }

  onBeforeSettle(event: AgentBeforeSettleEvent, ctx: ExtensionContext): AgentBeforeSettleEventResult | undefined {
    this.lastCtx = ctx;
    if (!this.overflowContinue) return undefined;
    this.overflowContinue = false;
    if (event.outcome === 'aborted' || ctx.signal?.aborted) return undefined;
    // pi only continues when the boundary context ends on a non-assistant message. The failed
    // assistant stays in the transcript, so add a hidden marker that our request transform strips.
    const marker: CustomMessageEntryDraft = {
      type: 'custom_message',
      customType: CONTEXT_CONTINUATION_TYPE,
      content: '',
      display: false,
    };
    return { entries: [...event.entries, marker], continue: true };
  }
}
