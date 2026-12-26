// Settings for the app's deterministic, model-only context compression. The extension applies
// them to the outgoing request; pi's own session-mutating compaction is always disabled.

export const COMPRESSION_LANGUAGES = ['auto', 'en', 'zh'] as const;
export type ContextCompressionLanguage = (typeof COMPRESSION_LANGUAGES)[number];

export const TOKEN_ESTIMATE_MODES = ['cjk', 'ascii'] as const;
export type TokenEstimateMode = (typeof TOKEN_ESTIMATE_MODES)[number];

export const MODEL_SWITCH_MODES = ['off', 'notice', 'auto'] as const;
export type ModelSwitchMode = (typeof MODEL_SWITCH_MODES)[number];

/** Dsh-dcp-style knobs, stored as one object so the Settings page can edit a single key set. */
export interface ContextCompressionSettings {
  /** Master switch for automatic compression of the model request. Manual compression still works. */
  auto: boolean;
  /** Compress when the model context reaches this share of the model's window. */
  thresholdRatio: number;
  /** How much of the window (recent tokens) the request keeps verbatim. */
  retainRatio: number;
  /** Compress after this many assistant replies; 0 turns the round trigger off. */
  roundInterval: number;
  /** What to do when the session's model changes. */
  modelSwitch: ModelSwitchMode;
  /** Size gate for model-switch handling; 0 disables the gate. */
  modelSwitchMinTokens: number;
  /** Checkpoint language; `auto` follows the app language. */
  language: ContextCompressionLanguage;
  /** How the summary budget prices text. */
  tokenEstimate: TokenEstimateMode;
  /** Maximum bullets per checkpoint section. */
  maxItems: number;
  /** Maximum characters per bullet. */
  maxItemChars: number;
  /** Maximum tokens for the generated checkpoint. */
  maxSummaryTokens: number;
  /** Replace old duplicate tool results and stale error bodies in the request before summarizing. */
  pruneBeforeCompact: boolean;
  /** Deduplicate repeated tool calls in the checkpoint and prune repeated tool outputs from the request. */
  dedup: boolean;
  /** Keep only recent errors in the request and collapse stale verbose error bodies. */
  purgeErrors: boolean;
  /** Assistant turns an error result must survive before its body may be pruned. */
  purgeErrorTurns: number;
  /** Tool names or glob patterns whose results are never deduplicated or pruned. */
  protectedTools: string[];
  /** File globs whose tool results are never deduplicated or pruned. */
  protectedFilePatterns: string[];
}

/** Limits shared by normalization and the Settings inputs. */
export const CONTEXT_COMPRESSION_LIMITS = {
  thresholdRatio: { min: 0.05, max: 0.95 },
  retainRatio: { min: 0, max: 0.9 },
  roundInterval: { min: 0, max: 1000 },
  modelSwitchMinTokens: { min: 0, max: 10_000_000 },
  maxItems: { min: 1, max: 50 },
  maxItemChars: { min: 20, max: 2000 },
  maxSummaryTokens: { min: 256, max: 16000 },
  purgeErrorTurns: { min: 0, max: 100 },
} as const;

export const DEFAULT_CONTEXT_COMPRESSION: ContextCompressionSettings = {
  auto: true,
  thresholdRatio: 0.7,
  retainRatio: 0.16,
  roundInterval: 50,
  modelSwitch: 'notice',
  modelSwitchMinTokens: 32768,
  language: 'auto',
  tokenEstimate: 'cjk',
  maxItems: 10,
  maxItemChars: 200,
  maxSummaryTokens: 2048,
  pruneBeforeCompact: true,
  dedup: true,
  purgeErrors: true,
  purgeErrorTurns: 4,
  protectedTools: ['write', 'edit', 'apply_patch'],
  protectedFilePatterns: [],
};

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, number));
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(clampNumber(value, fallback, min, max));
}

function clampRatio(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(clampNumber(value, fallback, min, max) * 10_000) / 10_000;
}

function normalizeList(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/** Stored settings can be hand-edited or from an older version: bring every key into range. */
export function normalizeContextCompression(raw: unknown): ContextCompressionSettings {
  const input =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<ContextCompressionSettings>) : {};
  const limits = CONTEXT_COMPRESSION_LIMITS;
  const thresholdRatio = clampRatio(
    input.thresholdRatio,
    DEFAULT_CONTEXT_COMPRESSION.thresholdRatio,
    limits.thresholdRatio.min,
    limits.thresholdRatio.max,
  );
  // Keep a retained tail shorter than the trigger point, otherwise a compaction has nothing to summarize.
  const retainMax = Math.min(limits.retainRatio.max, Math.max(0, thresholdRatio - 0.01));
  const retainRatio = clampRatio(
    input.retainRatio,
    DEFAULT_CONTEXT_COMPRESSION.retainRatio,
    limits.retainRatio.min,
    retainMax,
  );
  return {
    auto: typeof input.auto === 'boolean' ? input.auto : DEFAULT_CONTEXT_COMPRESSION.auto,
    thresholdRatio,
    retainRatio,
    roundInterval: clampInteger(
      input.roundInterval,
      DEFAULT_CONTEXT_COMPRESSION.roundInterval,
      limits.roundInterval.min,
      limits.roundInterval.max,
    ),
    modelSwitch: oneOf(input.modelSwitch, MODEL_SWITCH_MODES, DEFAULT_CONTEXT_COMPRESSION.modelSwitch),
    modelSwitchMinTokens: clampInteger(
      input.modelSwitchMinTokens,
      DEFAULT_CONTEXT_COMPRESSION.modelSwitchMinTokens,
      limits.modelSwitchMinTokens.min,
      limits.modelSwitchMinTokens.max,
    ),
    language: oneOf(input.language, COMPRESSION_LANGUAGES, DEFAULT_CONTEXT_COMPRESSION.language),
    tokenEstimate: oneOf(input.tokenEstimate, TOKEN_ESTIMATE_MODES, DEFAULT_CONTEXT_COMPRESSION.tokenEstimate),
    maxItems: clampInteger(
      input.maxItems,
      DEFAULT_CONTEXT_COMPRESSION.maxItems,
      limits.maxItems.min,
      limits.maxItems.max,
    ),
    maxItemChars: clampInteger(
      input.maxItemChars,
      DEFAULT_CONTEXT_COMPRESSION.maxItemChars,
      limits.maxItemChars.min,
      limits.maxItemChars.max,
    ),
    maxSummaryTokens: clampInteger(
      input.maxSummaryTokens,
      DEFAULT_CONTEXT_COMPRESSION.maxSummaryTokens,
      limits.maxSummaryTokens.min,
      limits.maxSummaryTokens.max,
    ),
    pruneBeforeCompact:
      typeof input.pruneBeforeCompact === 'boolean'
        ? input.pruneBeforeCompact
        : DEFAULT_CONTEXT_COMPRESSION.pruneBeforeCompact,
    dedup: typeof input.dedup === 'boolean' ? input.dedup : DEFAULT_CONTEXT_COMPRESSION.dedup,
    purgeErrors: typeof input.purgeErrors === 'boolean' ? input.purgeErrors : DEFAULT_CONTEXT_COMPRESSION.purgeErrors,
    purgeErrorTurns: clampInteger(
      input.purgeErrorTurns,
      DEFAULT_CONTEXT_COMPRESSION.purgeErrorTurns,
      limits.purgeErrorTurns.min,
      limits.purgeErrorTurns.max,
    ),
    protectedTools: normalizeList(input.protectedTools, DEFAULT_CONTEXT_COMPRESSION.protectedTools),
    protectedFilePatterns: normalizeList(
      input.protectedFilePatterns,
      DEFAULT_CONTEXT_COMPRESSION.protectedFilePatterns,
    ),
  };
}

/** The checkpoint's own language: `auto` follows the app's active locale. */
export function resolveCompressionLanguage(language: ContextCompressionLanguage, locale: 'en' | 'zh'): 'en' | 'zh' {
  return language === 'auto' ? locale : language;
}

/** Custom session entry for one compression checkpoint: display-only, never part of the model context. */
export const CONTEXT_COMPRESSION_MARKER_TYPE = 'pi-studio-context-compression-marker';

/** What the transcript shows for a compression that changed the next request. */
export interface ContextCompressionMarker {
  /** The checkpoint summary the next request uses; empty for a pass that only pruned tool output. */
  summary: string;
  /** History records this pass removed from the model context. */
  messages: number;
  /** Estimated tokens those records cost in the previous request. */
  tokens: number;
  /** When the checkpoint was created. */
  at: number;
}

/** Defensive read for a marker written by this or an older build. */
export function normalizeContextCompressionMarker(raw: unknown): ContextCompressionMarker | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Partial<ContextCompressionMarker>;
  if (typeof input.summary !== 'string') return undefined;
  if (typeof input.messages !== 'number' || !Number.isInteger(input.messages) || input.messages < 0) return undefined;
  if (typeof input.tokens !== 'number' || !Number.isFinite(input.tokens) || input.tokens < 0) return undefined;
  if (typeof input.at !== 'number' || !Number.isFinite(input.at) || input.at < 0) return undefined;
  return { summary: input.summary, messages: input.messages, tokens: input.tokens, at: input.at };
}
