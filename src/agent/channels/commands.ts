// What a chat message means. Kept pure so the router can be tested without a hub, a bot or a network.
import { IM_COMMAND_HELP } from '@shared/channels';
import { tr } from '@shared/i18n/runtime';
import type { MessageKey } from '@shared/i18n';
import { projectPathKey } from '@shared/project-path';
import {
  PERMISSION_CHOICES,
  PERMISSION_MODES,
  PLAN_CHOICES,
  type PermissionMode,
  type Question,
  type QuestionAnswer,
  type QuestionOption,
  type SessionKind,
  type UiRequest,
  type UiResponse,
} from '@shared/protocol';

export interface SessionListOptions {
  all: boolean;
  /** Null means every session; the service fills in the default when the flag is absent. */
  limit: number | null;
}

export const DEFAULT_SESSION_LIST_LIMIT = 10;
export const MAX_SESSION_LIST_LIMIT = 50;

export type ChatCommand =
  | { kind: 'help' }
  | { kind: 'sessions'; all: boolean; limit: number | null }
  | { kind: 'status' }
  | { kind: 'bind'; session?: string }
  | { kind: 'new'; title?: string }
  | { kind: 'stop' }
  | { kind: 'force'; text?: string }
  | { kind: 'pending' }
  | { kind: 'answer'; approve: boolean }
  | { kind: 'workplace'; target?: string }
  | { kind: 'workplaces' }
  | { kind: 'permission'; mode?: string }
  | { kind: 'permissions' }
  | { kind: 'persona'; target?: string }
  | { kind: 'personas' }
  | { kind: 'mcp'; target?: string }
  | { kind: 'usage'; name: string }
  | { kind: 'prompt'; text: string }
  | { kind: 'unknown'; name: string };

/** `/use@SomeBot abc` is how a group mentions a bot; the suffix is not part of the command. */
const COMMAND = /^\/([a-z]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i;

/** Plain words that answer a pending confirmation, with or without a leading slash. */
const AFFIRM_WORDS = new Set([
  'yes',
  'y',
  'yeah',
  'yep',
  'yup',
  'ok',
  'okay',
  'sure',
  'allow',
  'allowed',
  'approve',
  'approved',
  'accept',
  'accepted',
  'confirm',
  'confirmed',
  '是',
  '是的',
  '好',
  '好的',
  '行',
  '可以',
  '确认',
  '确定',
  '同意',
  '批准',
  '允许',
  '通过',
]);
const DENY_WORDS = new Set([
  'no',
  'n',
  'nah',
  'nope',
  'deny',
  'denied',
  'reject',
  'rejected',
  'refuse',
  'refused',
  'decline',
  'declined',
  'cancel',
  'cancelled',
  'canceled',
  '不',
  '否',
  '不要',
  '不行',
  '不同意',
  '不批准',
  '不允许',
  '拒绝',
  '驳回',
  '取消',
]);
/** Punctuation chat apps add around a one-word reply. */
const EDGE_PUNCTUATION = /^[\s.!?。！？,，、;；:：~～]+|[\s.!?。！？,，、;；:：~～]+$/gu;

function answerWord(raw: string): boolean | undefined {
  const word = raw.replace(EDGE_PUNCTUATION, '').toLowerCase();
  if (AFFIRM_WORDS.has(word)) return true;
  if (DENY_WORDS.has(word)) return false;
  return undefined;
}

/** One option offered by a request that is not a `questions` request. */
interface Choice {
  label: string;
  value: string;
}

const PLAN_LABEL: Record<(typeof PLAN_CHOICES)[number], MessageKey> = {
  'Approve & edit workspace': 'plan.approveAuto',
  'Approve, ask for edits': 'plan.approveAsk',
  'Keep planning': 'plan.keep',
};

const PERMISSION_LABEL: Record<(typeof PERMISSION_CHOICES)[number], MessageKey> = {
  Allow: 'perm.allow',
  'Always allow': 'perm.alwaysAllow',
  Deny: 'perm.deny',
};

function permissionChoices(request: Extract<UiRequest, { kind: 'permission' }>): Choice[] {
  const choices = PERMISSION_CHOICES.map((value) => ({ label: tr(PERMISSION_LABEL[value]), value }));
  return request.allowAlways === false ? choices.filter((choice) => choice.value !== PERMISSION_CHOICES[1]) : choices;
}

function planChoices(): Choice[] {
  return PLAN_CHOICES.map((value) => ({ value, label: tr(PLAN_LABEL[value]) }));
}

function confirmChoices(): Choice[] {
  return [
    { label: tr('dialog.yes'), value: 'true' },
    { label: tr('dialog.no'), value: 'false' },
  ];
}

/** A reply compared as an option: no edge punctuation, no "(Recommended)" suffix, collapsed case. */
const RECOMMENDED_SUFFIX = /\s*[（(]\s*(?:推荐|recommended)\s*[)）]\s*$/iu;

function optionKey(value: string): string {
  return value.replace(EDGE_PUNCTUATION, '').replace(RECOMMENDED_SUFFIX, '').replace(/\s+/gu, ' ').trim().toLowerCase();
}

/** The 1-based option a reply names, when the whole reply is one number. */
function optionNumber(raw: string, count: number): number | undefined {
  const match = /^\s*(?:选项|option)?\s*(\d+)\s*(?:[.、:：)）])?\s*$/iu.exec(raw);
  if (!match) return undefined;
  const number = Number(match[1]);
  return number >= 1 && number <= count ? number : undefined;
}

/** The option a reply names by number or label. */
function findChoice(choices: readonly Choice[], raw: string): Choice | undefined {
  const index = optionNumber(raw, choices.length);
  if (index !== undefined) return choices[index - 1];
  const key = optionKey(raw);
  if (!key) return undefined;
  return choices.find((choice) => optionKey(choice.value) === key || optionKey(choice.label) === key);
}

/** What a chat reply means for one pending request, plus a short label for the acknowledgement. */
export interface PendingReply {
  response: UiResponse;
  /** The option label or typed text, for the chat confirmation. */
  label: string;
  /** Set when the request is an approve/deny dialog and the reply decided it. */
  verdict?: 'yes' | 'no';
}

function permissionReply(request: Extract<UiRequest, { kind: 'permission' }>, raw: string): PendingReply | undefined {
  const matched = findChoice(permissionChoices(request), raw);
  if (matched) {
    return {
      response: { value: matched.value },
      label: matched.label,
      verdict: matched.value === PERMISSION_CHOICES[2] ? 'no' : 'yes',
    };
  }
  const word = answerWord(raw);
  if (word === undefined) return undefined;
  return word
    ? { response: { value: PERMISSION_CHOICES[0] }, label: tr('perm.allow'), verdict: 'yes' }
    : { response: { value: PERMISSION_CHOICES[2] }, label: tr('perm.deny'), verdict: 'no' };
}

function planReply(raw: string): PendingReply | undefined {
  const matched = findChoice(planChoices(), raw);
  if (matched) return { response: { value: matched.value }, label: matched.label };
  const word = answerWord(raw);
  if (word === true) return { response: { value: PLAN_CHOICES[1] }, label: tr(PLAN_LABEL[PLAN_CHOICES[1]]) };
  if (word === false) return { response: { value: PLAN_CHOICES[2] }, label: tr(PLAN_LABEL[PLAN_CHOICES[2]]) };
  return undefined;
}

function confirmReply(raw: string): PendingReply | undefined {
  const matched = findChoice(confirmChoices(), raw);
  if (matched) {
    const confirmed = matched.value === 'true';
    return { response: { confirmed }, label: matched.label, verdict: confirmed ? 'yes' : 'no' };
  }
  const word = answerWord(raw);
  if (word === undefined) return undefined;
  return {
    response: { confirmed: word },
    label: tr(word ? 'dialog.yes' : 'dialog.no'),
    verdict: word ? 'yes' : 'no',
  };
}

function questionOption(question: Question, raw: string): QuestionOption | undefined {
  const index = optionNumber(raw, question.options.length);
  if (index !== undefined) return question.options[index - 1];
  const key = optionKey(raw);
  if (!key) return undefined;
  return question.options.find((option) => optionKey(option.label) === key);
}

function parseQuestionAnswer(question: Question, raw: string): QuestionAnswer {
  const text = raw.trim();
  if (!text) return { selected: [] };
  const one = questionOption(question, text);
  if (!question.multiSelect) return one ? { selected: [one.label] } : { selected: [], other: text };
  if (one) return { selected: [one.label] };
  const numeric = text.split(/[\s,，、;；|]+/u).filter(Boolean);
  if (numeric.length > 0 && numeric.every((token) => optionNumber(token, question.options.length) !== undefined)) {
    const selected = numeric.map((token) => {
      const index = optionNumber(token, question.options.length) as number;
      return question.options[index - 1].label;
    });
    return { selected: [...new Set(selected)] };
  }
  const separated = text
    .split(/[,，、;；|]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (separated.length > 1) {
    const selected: string[] = [];
    for (const part of separated) {
      const option = questionOption(question, part);
      if (!option) {
        selected.length = 0;
        break;
      }
      selected.push(option.label);
    }
    if (selected.length) return { selected: [...new Set(selected)] };
  }
  return { selected: [], other: text };
}

function questionsResponse(request: Extract<UiRequest, { kind: 'questions' }>, raw: string): UiResponse | undefined {
  const text = raw.trim();
  if (!text || !request.questions.length) return undefined;
  const { questions } = request;
  const parseParts = (parts: readonly string[]): UiResponse => ({
    answers: questions.map((question, index) => {
      const answer = parseQuestionAnswer(question, parts[index]);
      const other = answer.other?.trim();
      return { selected: answer.selected, ...(other ? { other } : {}) };
    }),
  });
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === questions.length) return parseParts(lines);
  const separated = text
    .split(/\s*[;；|]\s*/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (separated.length === questions.length) return parseParts(separated);
  if (questions.length > 1 && questions.every((question) => !question.multiSelect)) {
    const tokens = text.split(/[\s,，、]+/u).filter(Boolean);
    if (tokens.length === questions.length) {
      const choices = tokens.map((token, index) => questionOption(questions[index], token));
      if (choices.every(Boolean))
        return {
          answers: choices.map((option) => ({ selected: [option!.label] })),
        };
    }
  }
  if (questions.length === 1) return parseParts([text]);
  return undefined;
}

function questionAnswerSummary(response: UiResponse): string {
  return (response.answers ?? [])
    .map((answer) => [...answer.selected, ...(answer.other?.trim() ? [answer.other.trim()] : [])].join(', '))
    .filter(Boolean)
    .join(' / ');
}

/** A chat reply that can answer the request, or undefined when the reply is not an answer. */
export function interpretPendingReply(request: UiRequest, raw: string): PendingReply | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  switch (request.kind) {
    case 'permission':
      return permissionReply(request, text);
    case 'plan':
      return planReply(text);
    case 'confirm':
      return confirmReply(text);
    case 'questions': {
      const response = questionsResponse(request, text);
      if (!response) return undefined;
      return { response, label: questionAnswerSummary(response) || displayText(text) };
    }
    case 'select': {
      const index = optionNumber(text, request.options.length);
      if (index !== undefined) {
        const option = request.options[index - 1];
        return { response: { value: option }, label: displayText(option) };
      }
      const key = optionKey(text);
      const matched = request.options.find((item) => {
        const label = item.split(' — ')[0] ?? item;
        return optionKey(item) === key || optionKey(label) === key;
      });
      return { response: { value: matched ?? text }, label: displayText(matched ?? text) };
    }
    case 'input':
    case 'editor':
      return { response: { value: text }, label: displayText(text) };
  }
}

/** Requests whose answer can be free text, so a plain chat message should be tried as an answer first. */
export function acceptsFreeAnswer(request: UiRequest): boolean {
  return (
    request.kind === 'questions' || request.kind === 'select' || request.kind === 'input' || request.kind === 'editor'
  );
}

/** `--all` lifts the default limit; `--limit N` sets it. Anything else is a usage error. */
export function parseSessionList(rest: string): SessionListOptions | null {
  if (!rest) return { all: false, limit: null };
  const tokens = rest.split(/\s+/);
  let all = false;
  let limit: number | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].toLowerCase();
    if (token === '--all') {
      all = true;
      continue;
    }
    const value = /^--limit=(\d+)$/.exec(token)?.[1] ?? (token === '--limit' ? tokens[++i] : undefined);
    if (value === undefined) return null;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_SESSION_LIST_LIMIT) return null;
    limit = parsed;
  }
  return { all, limit };
}

/** A bare message is a prompt; a leading slash is a command. */
export function parseCommand(raw: string): ChatCommand {
  const text = raw.trim();
  if (!text) return { kind: 'prompt', text: '' };
  const match = COMMAND.exec(text);
  if (!match) {
    const answer = answerWord(text);
    if (answer !== undefined) return { kind: 'answer', approve: answer };
    return { kind: 'prompt', text };
  }
  const name = match[1].toLowerCase();
  const rest = (match[2] ?? '').trim();
  const first = () => rest.split(/\s+/)[0];
  switch (name) {
    case 'start':
    case 'help':
      return { kind: 'help' };
    case 'sessions':
    case 'list':
    case 'sessionlist': {
      const options = parseSessionList(rest);
      return options ? { kind: 'sessions', ...options } : { kind: 'usage', name: 'sessionlist' };
    }
    case 'session':
    case 'use':
    case 'switch':
      return { kind: 'bind', ...(rest ? { session: first() } : {}) };
    case 'new':
      return rest ? { kind: 'new', title: rest } : { kind: 'new' };
    case 'stop':
    case 'cancel':
      return { kind: 'stop' };
    case 'force':
      return { kind: 'force', ...(rest ? { text: rest } : {}) };
    case 'pending':
      return { kind: 'pending' };
    case 'yes':
    case 'approve':
    case 'ok':
      return { kind: 'answer', approve: true };
    case 'no':
    case 'deny':
    case 'reject':
      return { kind: 'answer', approve: false };
    case 'p':
    case 'prompt':
    case 'ask':
      return rest ? { kind: 'prompt', text: rest } : { kind: 'unknown', name };
    case 'workspace':
    case 'ws':
      return { kind: 'workplace', ...(rest ? { target: rest } : {}) };
    case 'workplacelist':
    case 'workspacelist':
    case 'workspaces':
    case 'wsl':
      return { kind: 'workplaces' };
    case 'permission':
    case 'perm':
      return { kind: 'permission', ...(rest ? { mode: first() } : {}) };
    case 'permissionlist':
    case 'permissions':
      return { kind: 'permissions' };
    case 'persona':
      return { kind: 'persona', ...(rest ? { target: rest } : {}) };
    case 'personalist':
    case 'personas':
      return { kind: 'personas' };
    case 'mcp':
      return { kind: 'mcp', ...(rest ? { target: rest } : {}) };
    default:
      return { kind: 'unknown', name };
  }
}

/** The help text one chat message can carry. */
export const helpText = (): string =>
  tr('im.help', {
    commands: IM_COMMAND_HELP.map((command) => `${command.syntax} — ${tr(command.description)}`).join('\n'),
  });

/** Chat output is plain text: keep control characters and newlines out of names and paths. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
export const displayText = (value: string) => value.replace(UNSAFE, ' ').replace(/\s+/gu, ' ').trim();

const MODE_LABEL: Record<PermissionMode, MessageKey> = {
  auto: 'mode.auto',
  default: 'mode.default',
  workspace: 'mode.workspace',
  plan: 'mode.plan',
  bypass: 'mode.bypass',
};

const MODE_DESCRIPTION: Record<PermissionMode, MessageKey> = {
  auto: 'mode.auto.desc',
  default: 'mode.default.desc',
  workspace: 'mode.workspace.desc',
  plan: 'mode.plan.desc',
  bypass: 'mode.bypass.desc',
};

export const modeLabel = (mode: PermissionMode) => tr(MODE_LABEL[mode]);

/** A mode by 1-based list position, id, or the localized label the list showed. */
export function resolvePermissionMode(raw: string): PermissionMode | undefined {
  const needle = raw.trim().toLowerCase();
  const byIndex = /^\d+$/.test(needle) ? PERMISSION_MODES[Number(needle) - 1] : undefined;
  if (byIndex) return byIndex;
  return PERMISSION_MODES.find((mode) => mode.toLowerCase() === needle || modeLabel(mode).toLowerCase() === needle);
}

export interface SessionListing {
  id: string;
  title?: string;
  status: 'idle' | 'running';
  projectPath?: string | null;
}

export interface SessionListFormat {
  limit?: number | null;
  /** The workplace the list is scoped to, when it is not every session. */
  scope?: string | null;
}

/** One line per session, newest first, numbered so `/session N` can bind it. */
export function formatSessions(
  sessions: readonly SessionListing[],
  currentId: string | undefined,
  options: SessionListFormat = {},
): string {
  if (!sessions.length)
    return options.scope
      ? tr('im.sessions.emptyScope', { scope: displayText(options.scope) })
      : tr('im.sessions.empty');
  const limit = options.limit === undefined ? DEFAULT_SESSION_LIST_LIMIT : options.limit;
  const shown = limit === null ? [...sessions] : sessions.slice(0, limit);
  const lines = shown.map((session, index) => {
    const mark = session.id === currentId ? '→ ' : '  ';
    const running = session.status === 'running' ? ' ⏳' : '';
    // Short ids stay whole so `/session` works on them; long (UUID) ones only need a unique prefix.
    const id = session.id.length > 12 ? session.id.slice(0, 8) : session.id;
    return `${index + 1}. ${mark}${id} ${displayText(session.title ?? '') || tr('im.untitled')}${running}`;
  });
  return [
    ...(options.scope ? [tr('im.sessions.scope', { scope: displayText(options.scope) })] : []),
    tr('im.sessions.header'),
    ...lines,
    tr('im.sessions.hint'),
  ].join('\n');
}

export interface WorkplaceListing {
  path: string;
  name: string;
  kind: SessionKind;
}

/** Work folders first, then Code projects: what `/new` can run in and `/sessionlist` can scope to. */
export function formatWorkplaces(items: readonly WorkplaceListing[], currentPath?: string | null): string {
  if (!items.length) return tr('im.workplaces.empty');
  const currentKey = currentPath ? projectPathKey(currentPath) : null;
  const lines = items.map((item, index) => {
    const kind = tr(item.kind === 'work' ? 'im.workplace.kind.work' : 'im.workplace.kind.code');
    const current = currentKey && projectPathKey(item.path) === currentKey ? ` ${tr('im.current')}` : '';
    return `${index + 1}. ${displayText(item.path)} · ${kind}${current}`;
  });
  return [tr('im.workplaces.header', { count: items.length }), ...lines, '', tr('im.workplaces.hint')].join('\n');
}

export interface McpListing {
  name: string;
  enabled: boolean;
}

/** Numbered MCP servers, each with its current on/off state for `/mcp N`. */
export function formatMcpServers(items: readonly McpListing[]): string {
  if (!items.length) return tr('im.mcp.empty');
  const lines = items.map((item, index) => {
    const state = tr(item.enabled ? 'im.mcp.on' : 'im.mcp.off');
    return `${index + 1}. ${displayText(item.name)} — ${state}`;
  });
  return [tr('im.mcp.header'), ...lines].join('\n');
}

export function formatPermissions(current: PermissionMode | null): string {
  const lines = PERMISSION_MODES.map((mode, index) => {
    const currentMark = mode === current ? ` ${tr('im.current')}` : '';
    return `${index + 1}. ${modeLabel(mode)} (${mode}) — ${tr(MODE_DESCRIPTION[mode])}${currentMark}`;
  });
  return [
    tr('im.permissions.header', { current: current ? modeLabel(current) : tr('im.status.none') }),
    ...lines,
    '',
    tr('im.permissions.hint'),
  ].join('\n');
}

export interface PersonaChoice {
  id: string;
  name: string;
  description?: string;
}

/** A persona by 1-based list position, id (or unique prefix), or exact name. */
export function resolvePersona(cards: readonly PersonaChoice[], raw: string): PersonaChoice | undefined {
  const target = raw.trim();
  const byIndex = /^\d+$/.test(target) ? cards[Number(target) - 1] : undefined;
  if (byIndex) return byIndex;
  const byId = cards.find((card) => card.id === target) ?? cards.find((card) => card.id.startsWith(target));
  if (byId) return byId;
  const needle = target.toLowerCase();
  const byName = cards.filter((card) => displayText(card.name).toLowerCase() === needle);
  return byName.length === 1 ? byName[0] : undefined;
}

export function formatPersonas(
  items: readonly PersonaChoice[],
  currentId: string | null,
  nextId: string | null,
): string {
  if (!items.length) return tr('im.personas.empty');
  const lines = items.map((item, index) => {
    const marks = [
      item.id === currentId ? tr('im.current') : '',
      item.id === nextId && item.id !== currentId ? tr('im.personas.next') : '',
    ].filter(Boolean);
    const summary = item.description?.trim() ? ` — ${displayText(item.description)}` : '';
    return `${index + 1}. ${displayText(item.name) || tr('im.untitled')}${summary}${marks.length ? ` ${marks.join(' ')}` : ''}`;
  });
  return [tr('im.personas.header', { count: items.length }), ...lines, '', tr('im.personas.hint')].join('\n');
}

export function usageText(name: string): string {
  switch (name) {
    case 'sessionlist':
      return tr('im.usage.sessionlist');
    default:
      return tr('im.unknown', { name });
  }
}

/** One pending request with enough detail to tell why it is asking. */
export function formatPendingRequest(request: UiRequest, index?: number): string {
  const prefix = index === undefined ? '' : `${index + 1}. `;
  const lines: string[] = [];
  switch (request.kind) {
    case 'permission': {
      lines.push(`${prefix}${tr('im.request.permission')}: ${displayText(request.title)}`);
      if (request.commandSummary)
        lines.push(`${tr('im.request.reason', { reason: displayText(request.commandSummary) })}`);
      permissionChoices(request).forEach((choice, choiceIndex) => lines.push(`   ${choiceIndex + 1}. ${choice.label}`));
      break;
    }
    case 'plan':
      lines.push(`${prefix}${tr('im.request.plan')}: ${displayText(request.title)}`);
      planChoices().forEach((choice, choiceIndex) => lines.push(`   ${choiceIndex + 1}. ${choice.label}`));
      break;
    case 'confirm':
      lines.push(`${prefix}${tr('im.request.confirm')}: ${displayText(request.title)}`);
      if (request.message) lines.push(displayText(request.message));
      confirmChoices().forEach((choice, choiceIndex) => lines.push(`   ${choiceIndex + 1}. ${choice.label}`));
      break;
    case 'questions':
      lines.push(`${prefix}${tr('im.request.questions')}:`);
      request.questions.forEach((question, qi) => {
        lines.push(`${qi + 1}. ${displayText(question.question)}`);
        question.options.forEach((option, oi) => {
          const description = option.description ? ` — ${displayText(option.description)}` : '';
          lines.push(`   ${oi + 1}. ${displayText(option.label)}${description}`);
        });
      });
      if (request.questions.length > 1) lines.push(`   ${tr('im.request.questions.multi')}`);
      break;
    case 'select':
      lines.push(`${prefix}${tr('im.request.select')}: ${displayText(request.title)}`);
      request.options.forEach((option, i) => lines.push(`${i + 1}. ${displayText(option)}`));
      break;
    case 'input':
    case 'editor':
      lines.push(
        `${prefix}${tr(request.kind === 'editor' ? 'im.request.editor' : 'im.request.input')}: ${displayText(request.title)}`,
      );
      if (request.placeholder) lines.push(`   ${displayText(request.placeholder)}`);
      if (request.prefill) lines.push(`   ${displayText(request.prefill)}`);
      break;
  }
  return lines.join('\n');
}

/** What `/pending` and the turn's waiting notice show. */
export function formatPending(requests: readonly UiRequest[]): string {
  if (!requests.length) return tr('im.pending.none');
  const multiple = requests.length > 1;
  return [
    tr('im.pending.header'),
    ...requests.map((request, index) => formatPendingRequest(request, multiple ? index : undefined)),
    tr('im.pending.hint'),
  ].join('\n');
}

/** Keep one reply inside what a chat app will take; the full answer stays in the session. */
export function clip(text: string, max = 3500): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n…`;
}
