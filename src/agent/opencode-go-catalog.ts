// OpenCode Go publishes its live model catalog at the gateway's `/models`; pi ships a
// static copy of it. Wrap the built-in provider so catalog refreshes read the live
// list (new model revisions, limits and prices) and fall back to the stored/static
// list when the request fails.
import type {
  AnyModel,
  Api,
  Model,
  ModelCost,
  ModelInputModality,
  Provider,
  RefreshModelsContext,
} from '@earendil-works/pi-ai';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { OPENCODE_GO_BASE_URL, parseOpencodeCatalog } from '@shared/opencode-go';

const OPENCODE_GO_ID = 'opencode-go';
const CATALOG_TIMEOUT_MS = 15_000;
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const PROTOCOL_KEYS: Record<string, string> = {
  'openai-completions': 'chat-completions',
  'openai-responses': 'responses',
  'anthropic-messages': 'messages',
  'google-generative-ai': 'generate-content',
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const record = (value: unknown): Record<string, unknown> => (isObject(value) ? value : {});
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

function catalogRows(payload: unknown): Record<string, unknown>[] {
  const raw = record(payload);
  const rows = Array.isArray(raw.data) ? raw.data : Array.isArray(payload) ? payload : [];
  return rows.filter(isObject);
}

function compatibility(api: string, row: Record<string, unknown>): Model<Api>['compat'] {
  const capabilities = record(row.capabilities);
  const protocolKey = PROTOCOL_KEYS[api];
  const protocol = protocolKey ? record(record(row.api)[protocolKey]) : {};
  const serverCapabilities = record(protocol.capabilities);
  const mergedCapabilities = { ...capabilities, ...serverCapabilities };
  const reasoning = { ...record(capabilities.reasoning), ...record(serverCapabilities.reasoning) };
  const tools = { ...record(capabilities.tools), ...record(serverCapabilities.tools) };
  const protocolCompat = record(protocol.compatibility);
  const family = `${String(row.family ?? '')} ${String(row.canonical_id ?? '')}`.toLowerCase();
  const systemUpdates = mergedCapabilities.system_updates === true;
  const toolUpdates = tools.updates === true;

  if (api === 'openai-completions') {
    const thinkingFormat = /deepseek|moonshot|kimi|longcat|meituan/.test(family)
      ? 'deepseek'
      : /zhipu|\bglm/.test(family)
        ? 'zai'
        : /qwen|alibaba/.test(family)
          ? 'qwen'
          : 'openai';
    const budgetField = ['thinking_budget', 'thinking_budget_tokens', 'thinking_token_budget'].includes(
      String(protocolCompat.thinking_budget_field),
    )
      ? (protocolCompat.thinking_budget_field as 'thinking_budget' | 'thinking_budget_tokens' | 'thinking_token_budget')
      : isObject(reasoning.budget)
        ? ('thinking_token_budget' as const)
        : undefined;
    return {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      supportsReasoningEffort: Array.isArray(reasoning.effort) && reasoning.effort.length > 0,
      supportsStrictMode: tools.strict === true,
      supportsMidConvoSystemMessages: systemUpdates,
      supportsMidConvoToolAdditions: toolUpdates,
      requiresReasoningContentOnAssistantMessages: protocolCompat.reasoning_field === 'reasoning_content',
      thinkingFormat,
      ...(budgetField ? { thinkingTokenBudgetField: budgetField } : {}),
    } as Model<Api>['compat'];
  }
  if (api === 'openai-responses') {
    return {
      sessionAffinityFormat: 'openai-nosession',
      supportsStrictMode: tools.strict === true,
      supportsMidConvoSystemMessages: systemUpdates,
      supportsAdditionalTools: toolUpdates,
      supportsMidConvoEffort: mergedCapabilities.effort_updates === true,
    } as Model<Api>['compat'];
  }
  if (api === 'anthropic-messages') {
    return {
      forceAdaptiveThinking:
        reasoning.supported === true &&
        Array.isArray(reasoning.effort) &&
        reasoning.effort.length > 0 &&
        !isObject(reasoning.budget),
      supportsTemperature: mergedCapabilities.temperature !== false,
      supportsStrictTools: tools.strict === true,
      supportsMidConvoSystemMessages: systemUpdates,
      supportsMidConvoToolChanges: toolUpdates,
      supportsMidConvoEffort: mergedCapabilities.effort_updates === true,
      ...(/qwen|alibaba/.test(family) ? { allowEmptySignature: true } : {}),
    } as Model<Api>['compat'];
  }
  return undefined;
}

/** Turn the gateway's catalog into pi models, keeping the built-in details for known ids. */
export function opencodeCatalogModels(payload: unknown, baseline: ReadonlyMap<string, Model<Api>>): Model<Api>[] {
  const rows = new Map<string, Record<string, unknown>>();
  for (const row of catalogRows(payload)) {
    const id = text(row.id);
    if (id && !rows.has(id)) rows.set(id, row);
  }
  const out: Model<Api>[] = [];
  for (const parsed of parseOpencodeCatalog(payload)) {
    const base = baseline.get(parsed.id);
    const row = rows.get(parsed.id) ?? {};
    const api = (parsed.api ?? base?.api ?? 'openai-completions') as Api;
    const reasoningSupport = record(record(row.capabilities).reasoning).supported;
    const input = (parsed.input ?? base?.input ?? ['text']).filter(
      (value): value is ModelInputModality => value === 'text' || value === 'image',
    );
    const cost: ModelCost = parsed.cost
      ? {
          input: parsed.cost.input ?? 0,
          output: parsed.cost.output ?? 0,
          cacheRead: parsed.cost.cacheRead ?? 0,
          cacheWrite: parsed.cost.cacheWrite ?? 0,
        }
      : (base?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    const model: Model<Api> = {
      ...base,
      id: parsed.id,
      name: parsed.name ?? base?.name ?? parsed.id,
      api,
      provider: OPENCODE_GO_ID,
      baseUrl: parsed.baseUrl ?? base?.baseUrl ?? OPENCODE_GO_BASE_URL,
      input: input.includes('text') ? input : ['text', ...input],
      cost,
      contextWindow: parsed.contextWindow ?? base?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
      maxTokens: parsed.maxTokens ?? base?.maxTokens ?? DEFAULT_MAX_TOKENS,
      reasoning:
        typeof reasoningSupport === 'boolean' ? reasoningSupport : (parsed.reasoning ?? base?.reasoning ?? false),
      thinkingLevelMap: parsed.thinkingLevelMap ?? base?.thinkingLevelMap,
      compat: base?.compat ?? compatibility(api, row),
      type: 'chat',
    };
    out.push(model);
  }
  return out;
}

async function fetchCatalog(url: string, apiKey: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
    signal,
  });
  if (!response.ok) throw new Error(`OpenCode Go model catalog request failed: ${response.status}`);
  return response.json() as Promise<unknown>;
}

export interface OpencodeGoCatalogOptions {
  /** Override the catalog URL (tests). */
  catalogUrl?: string;
  /** Override fetch (tests). */
  fetch?: typeof fetch;
}

const modelKey = (model: AnyModel) => `${model.type ?? 'chat'}\0${model.id}`;

/** The built-in provider with a live gateway catalog overlay. */
export function opencodeGoProvider(options: OpencodeGoCatalogOptions = {}): Provider {
  const base = builtinProviders().find((provider) => provider.id === OPENCODE_GO_ID);
  if (!base) throw new Error(`pi does not ship the ${OPENCODE_GO_ID} provider`);
  const baseline = base.getAllModels?.() ?? base.getModels();
  const baselineChat = new Map(base.getModels().map((model) => [model.id, model]));
  let dynamicModels: AnyModel[] = [];
  const allModels = (): AnyModel[] => {
    const merged = new Map<string, AnyModel>();
    for (const model of baseline) merged.set(modelKey(model), model);
    for (const model of dynamicModels) merged.set(modelKey(model), model);
    return [...merged.values()];
  };
  return {
    ...base,
    getModels: () =>
      allModels().filter((model): model is Model<Api> => model.type === undefined || model.type === 'chat'),
    getAllModels: allModels,
    refreshModels: async (context: RefreshModelsContext) => {
      const stored = (context.stored?.models ?? []).filter((model) => model.provider === OPENCODE_GO_ID);
      if (!(await context.publish({ update: () => (dynamicModels = stored) }))) return;
      if (!context.allowNetwork || context.signal.aborted) return;
      const apiKey = context.credential?.type === 'api_key' ? context.credential.key : undefined;
      if (!apiKey) return;
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(CATALOG_TIMEOUT_MS)]);
      const payload = await fetchCatalog(
        options.catalogUrl ?? `${OPENCODE_GO_BASE_URL}/models`,
        apiKey,
        options.fetch ?? fetch,
        signal,
      );
      if (signal.aborted) return;
      const models = opencodeCatalogModels(payload, baselineChat);
      if (!models.length) return;
      await context.publish({
        persist: { models, checkedAt: Date.now() },
        update: () => (dynamicModels = models),
      });
    },
  };
}
