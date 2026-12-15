// OpenCode Go is an OpenAI-compatible model gateway sold as a subscription
// (opencode.ai/inference/go/v1). It has no SDK of its own in pi, so the desktop
// treats it as a custom endpoint and adds the two things a plain endpoint does
// not know about: the rich catalog behind `/models` (limits, prices, reasoning)
// and the `x-opencode-session` route header that keeps one conversation on the
// gateway node holding its prompt cache. Without that header every turn can land
// on a cold node and the prompt is re-billed as fresh input.
import { THINKING_LEVELS, type EndpointModel, type ThinkingLevel, type ThinkingLevelMap } from './protocol';

/**
 * pi already ships `opencode-go` as a built-in provider (API-key auth, one model entry per protocol),
 * so the desktop does not create it. This module only adds what the built-in catalog cannot know:
 * how to read the gateway's live `/models` payload, and the route header named below. The chat base
 * is here for callers that need the gateway's OpenAI-compatible URL.
 */
export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
/** Session-affinity header the gateway uses to pin a conversation's prompt cache to one node. */
export const OPENCODE_SESSION_HEADER = 'x-opencode-session';
/** Gateway root the per-protocol endpoints hang off. */
const OPENCODE_GO_ROOT = 'https://opencode.ai/inference/go';

/**
 * Catalog protocol name → the pi api it speaks and the gateway path serving it. `interactions` is the
 * Gemini-only API pi has no adapter for, so it is skipped in favour of `generate-content`.
 */
const PROTOCOLS: Record<string, { api: string; path: string }> = {
  'chat-completions': { api: 'openai-completions', path: 'openai/v1' },
  responses: { api: 'openai-responses', path: 'openai/v1' },
  messages: { api: 'anthropic-messages', path: 'anthropic/v1' },
  'generate-content': { api: 'google-generative-ai', path: 'google/v1beta' },
};
/** When a row offers several protocols, the one pi's adapters handle best wins. */
const PROTOCOL_ORDER = ['chat-completions', 'responses', 'messages', 'generate-content'];

/** The protocol a catalog row declares, and the endpoint object that describes it. */
function modelProtocol(api: unknown): { api: string; baseUrl: string } | undefined {
  const declared = isObject(api) ? api : undefined;
  if (!declared) return undefined;
  const recommended = typeof declared.recommended_api === 'string' ? declared.recommended_api : undefined;
  const names = [...new Set([...(recommended ? [recommended] : []), ...PROTOCOL_ORDER])];
  for (const name of names) {
    const protocol = PROTOCOLS[name];
    const endpoint = declared[name];
    if (!protocol || !isObject(endpoint)) continue;
    return { api: protocol.api, baseUrl: text(endpoint.base_url) ?? `${OPENCODE_GO_ROOT}/${protocol.path}` };
  }
  return undefined;
}

/** Hosts the Go (and Free) gateways serve from. */
const GATEWAY_HOST = 'opencode.ai';
const GO_PATH = /^\/inference\/(?:go|free)?\/?/i;

/** True for a base URL pointing at the OpenCode gateway, whatever protocol prefix it uses. */
export function isOpencodeGoUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    return url.hostname.toLowerCase() === GATEWAY_HOST && GO_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

const nonNegative = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Input kinds pi's Model understands; anything else in the catalog is ignored. */
const INPUT_KINDS = ['text', 'image', 'audio', 'video'];

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** The gateway declares the supported reasoning efforts; pi wants one slot per level. */
function reasoningLevels(reasoning: Record<string, unknown>): ThinkingLevelMap | undefined {
  if (reasoning.supported !== true || !Array.isArray(reasoning.effort)) return undefined;
  const effort = reasoning.effort.filter((value): value is string => typeof value === 'string');
  if (!effort.length) return undefined;
  const map: ThinkingLevelMap = Object.fromEntries(THINKING_LEVELS.map((level) => [level, null]));
  for (const value of effort) {
    const level = value === 'none' ? 'off' : value;
    if ((THINKING_LEVELS as readonly string[]).includes(level)) map[level as ThinkingLevel] = value;
  }
  return map;
}

/** One row of the gateway catalog, before it becomes a models.json model. */
function catalogRow(row: Record<string, unknown>): EndpointModel | undefined {
  const id = text(row.id);
  if (!id) return undefined;
  if (row.type !== undefined && row.type !== 'chat') return undefined;
  const limit = isObject(row.limit) ? row.limit : {};
  const cost = isObject(row.cost) && isObject(row.cost.text) ? row.cost.text : undefined;
  const inputCost = cost && isObject(cost.input) ? cost.input : undefined;
  const cache = inputCost && isObject(inputCost.cache) ? inputCost.cache : undefined;
  const outputCost = cost && isObject(cost.output) ? cost.output : undefined;
  const capabilities = isObject(row.capabilities) ? row.capabilities : {};
  const reasoning = isObject(capabilities.reasoning) ? capabilities.reasoning : {};
  const modalities = isObject(row.modalities) && Array.isArray(row.modalities.input) ? row.modalities.input : undefined;
  const price = (source: Record<string, unknown> | undefined) =>
    source === undefined ? undefined : nonNegative(source.price);
  // `cost.text.input` is `{ price, cache: { read } }`: the cache prices are scalars, not objects.
  const prices = {
    input: price(inputCost),
    output: price(outputCost),
    cacheRead: nonNegative(cache?.read),
    cacheWrite: nonNegative(cache?.write),
  };
  const knownCost = Object.values(prices).some((value) => value !== undefined);
  // `modalities.input` lists media types ("image/png"); pi only models the four kinds below.
  const inputs = modalities
    ?.filter((value): value is string => typeof value === 'string')
    .map((value) => value.split('/')[0])
    .filter((value): value is string => INPUT_KINDS.includes(value))
    .filter((value, index, all) => all.indexOf(value) === index);
  const protocol = modelProtocol(row.api);
  if (!protocol) return undefined;
  const levels = reasoningLevels(reasoning);
  return {
    id,
    api: protocol.api,
    baseUrl: protocol.baseUrl,
    name: text(row.name),
    contextWindow: positive(limit.context),
    maxTokens: positive(limit.output),
    reasoning: reasoning.supported === true ? true : undefined,
    ...(levels ? { thinkingLevelMap: levels } : {}),
    input: inputs?.length ? inputs : undefined,
    cost: knownCost
      ? {
          input: prices.input ?? 0,
          output: prices.output ?? 0,
          cacheRead: prices.cacheRead ?? 0,
          cacheWrite: prices.cacheWrite ?? 0,
        }
      : undefined,
    source: 'endpoint',
  };
}

/** True when a `/models` payload is the OpenCode catalog rather than a plain OpenAI list. */
export function isOpencodeCatalog(payload: unknown): boolean {
  const rows = isObject(payload) && Array.isArray(payload.data) ? payload.data : Array.isArray(payload) ? payload : [];
  return rows.some(
    (row) =>
      isObject(row) && isObject(row.api) && (row.owned_by === 'opencode' || isObject(row.cost) || isObject(row.limit)),
  );
}

/** Map the gateway's `/models` payload to the models the endpoint editor understands. */
export function parseOpencodeCatalog(payload: unknown): EndpointModel[] {
  const rows = isObject(payload) && Array.isArray(payload.data) ? payload.data : Array.isArray(payload) ? payload : [];
  const out: EndpointModel[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isObject(row)) continue;
    const model = catalogRow(row);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
