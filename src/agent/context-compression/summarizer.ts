// Deterministic checkpoint generator. It reads the same pi message region a model summarizer
// would see and keeps the verbatim facts (requests, files, commands, errors, todos) without
// sending anything to a model. The section names follow dsh-dcp's checkpoint format.
import type { ContextCompressionSettings } from '@shared/context-compression';
import {
  createToolSignature,
  getFilePathsFromParameters,
  isFilePathProtected,
  isToolNameProtected,
  parseToolArguments,
} from './patterns';

export const SECTIONS = {
  intent: 'Primary Request and Intent',
  concepts: 'Key Technical Concepts',
  files: 'Files and Code',
  errors: 'Errors and Fixes',
  todos: 'Pending Jobs',
  current: 'Current Work',
  next: 'Next Step',
  context: 'Critical Context',
} as const;

type SectionKey = keyof typeof SECTIONS;

/** The part of a checkpoint that is still true for the next compaction. */
const SECTION_BY_HEADER: Record<string, SectionKey> = {
  'primary request and intent': 'intent',
  goal: 'intent',
  'key technical concepts': 'concepts',
  'files and code': 'files',
  'errors and fixes': 'errors',
  'pending jobs': 'todos',
  'next steps': 'todos',
  'current work': 'current',
  progress: 'context',
  'key decisions': 'context',
  'constraints & preferences': 'context',
  'critical context': 'context',
};

const SUMMARY_OPEN_TAGS = ['<compacted-summary>', '<summary>'] as const;
const SUMMARY_CLOSE_TAGS = ['</compacted-summary>', '</summary>'] as const;
const COMMAND_KEYS = ['command', 'cmd', 'script'];
const WRITE_TOOL = /write|edit|patch|delete|remove|mkdir|move|rename|create/i;
const COMMAND_CONCEPTS =
  /\b(git|npm|pnpm|yarn|bun|cargo|go|python|pip|uv|docker|kubectl|helm|make|gradle|maven|curl|terraform)\b/gi;
const TODO_LINE = /^\s*[-*]\s+\[( |x|X)\]\s*(.+)$/gm;
const MARKER_TODO_EN = /^\s*(?:TODO|FIXME)\s*[:：]\s*(.+)$/gim;
const MARKER_TODO_ZH = /^\s*待办\s*[:：]\s*(.+)$/gim;
const ERROR_LINE_EN =
  /(error|failed|failure|fatal|exception|enoent|eacces|eperm|denied|refused|not found|cannot |unable |exit code [1-9])/i;
const ERROR_LINE_ZH = /(失败|错误|报错|异常|找不到|未找到|不存在|无法|拒绝|超时|崩溃|致命)/i;
const CJK_CHAR = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/g;

const i18n = {
  en: {
    none: '(none)',
    elidedIntents: '({n} earlier user messages elided)',
    elidedErrors: '({n} earlier errors elided)',
    dedupNote: '{tool}({args}) ran {n}x — identical repeats, latest result kept in the retained tail',
    contextNote: '{messages} messages / {calls} tool calls compressed deterministically (no LLM summarization call)',
    recentCommands: 'Recent commands: {commands}',
    terseHeader: '{messages} messages ({calls} tool calls) compressed deterministically.',
  },
  zh: {
    none: '（无）',
    elidedIntents: '（省略 {n} 条较早的用户消息）',
    elidedErrors: '（省略 {n} 条较早的报错）',
    dedupNote: '{tool}({args}) 执行了 {n} 次 —— 重复调用，仅保留最近一次结果',
    contextNote: '确定性压缩了 {messages} 条消息 / {calls} 次工具调用（未调用 LLM 摘要）',
    recentCommands: '近期命令：{commands}',
    terseHeader: '确定性压缩了 {messages} 条消息（{calls} 次工具调用）。',
  },
} as const;

type Language = keyof typeof i18n;

/** Loose structural shape of a pi session message; it keeps this module independent of internal SDK types. */
export interface CompressionMessage {
  role?: string;
  content?: unknown;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  customType?: string;
  [key: string]: unknown;
}

interface ContentBlock {
  type?: string;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

interface ToolCallInfo {
  name: string;
  parsed: unknown;
}

export interface CompressionFacts {
  messageCount: number;
  intents: string[];
  files: Map<string, { reads: number; writes: number }>;
  commands: string[];
  errors: string[];
  pendingTodos: string[];
  completedTodos: Set<string>;
  concepts: Set<string>;
  dupCounts: Map<string, { name: string; parsed: unknown; count: number }>;
  toolCallCount: number;
  lastUserText: string;
  lastAssistantText: string;
  carried: Map<SectionKey, string[]>;
}

export type ResolvedCompressionConfig = Omit<ContextCompressionSettings, 'language'> & { language: Language };

/** Token heuristic: CJK scripts are ~2 chars/token, everything else ~4. */
export function estimateTextTokens(text: string, mode: 'cjk' | 'ascii' = 'cjk'): number {
  const source = String(text);
  if (mode === 'ascii') return Math.ceil(source.length / 4);
  const cjk = (source.match(CJK_CHAR) ?? []).length;
  return Math.ceil(cjk / 2 + (source.length - cjk) / 4);
}

function blocksOf(message: CompressionMessage): ContentBlock[] {
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }];
  if (!Array.isArray(message.content)) return [];
  return message.content.filter(
    (block): block is ContentBlock => typeof block === 'object' && block !== null && !Array.isArray(block),
  );
}

/** Text blocks only; thinking and images are not facts the checkpoint needs. */
function textOf(message: CompressionMessage): string {
  if (typeof message.content === 'string') return message.content;
  return blocksOf(message)
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n');
}

/** Estimate one message's tokens from its text, summary or tool-call arguments. */
export function estimateMessageTokens(message: CompressionMessage, mode: 'cjk' | 'ascii' = 'cjk'): number {
  if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
    return estimateTextTokens(typeof message.summary === 'string' ? message.summary : '', mode);
  }
  if (message.role === 'bashExecution') {
    if (message.excludeFromContext === true) return 0;
    const command = typeof message.command === 'string' ? message.command : '';
    const output = typeof message.output === 'string' ? message.output : '';
    return estimateTextTokens(`${command}\n${output}`, mode);
  }
  const parts: string[] = [];
  for (const block of blocksOf(message)) {
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'toolCall' && block.arguments !== undefined) {
      parts.push(typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments));
    }
  }
  return estimateTextTokens(parts.join('\n'), mode);
}

function errorPatterns(language: Language): RegExp[] {
  return language === 'zh' ? [ERROR_LINE_EN, ERROR_LINE_ZH] : [ERROR_LINE_EN];
}

function todoPatterns(language: Language): { checkbox: RegExp; markers: RegExp[] } {
  return { checkbox: TODO_LINE, markers: language === 'zh' ? [MARKER_TODO_EN, MARKER_TODO_ZH] : [MARKER_TODO_EN] };
}

/** Pick the most informative error line from multi-line tool output. */
export function extractErrorLine(text: string, language: Language = 'en'): string {
  const lines = String(text ?? '')
    .split('\n')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (lines.length === 0) return '';
  const regexes = errorPatterns(language);
  const sample = lines.length <= 80 ? lines : [...lines.slice(0, 60), ...lines.slice(-20)];
  return sample.find((line) => regexes.some((pattern) => pattern.test(line))) ?? lines[0];
}

/** Collapse whitespace and cap one item's length. */
export function clip(text: string, maxChars: number): string {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars - 1)}…`;
}

/** Parse a checkpoint's `##` sections and map old pi headings onto the dsh-dcp section names. */
export function parseCheckpointSections(text: string): Map<SectionKey, string[]> {
  let inner = text;
  for (let i = 0; i < SUMMARY_OPEN_TAGS.length; i += 1) {
    const open = SUMMARY_OPEN_TAGS[i];
    const close = SUMMARY_CLOSE_TAGS[i];
    const start = inner.indexOf(open);
    const end = inner.lastIndexOf(close);
    if (start !== -1 && end > start) {
      inner = inner.slice(start + open.length, end);
      break;
    }
  }
  const sections = new Map<SectionKey, string[]>();
  let current: SectionKey | undefined;
  for (const line of inner.split('\n')) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match !== null) {
      current = SECTION_BY_HEADER[match[1].trim().toLowerCase()];
      if (current && !sections.has(current)) sections.set(current, []);
      continue;
    }
    if (!current || line.trim().length === 0) continue;
    let item = line.trim().replace(/^[-*]\s+/, '');
    if (item.startsWith('###')) {
      item = item.replace(/^#{3,}\s*/, '');
      if (!item) continue;
    }
    sections.get(current)?.push(item);
  }
  return sections;
}

function argCommand(parsed: unknown): string | undefined {
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const params = parsed as Record<string, unknown>;
  for (const key of COMMAND_KEYS) {
    const value = params[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function argDisplay(name: string, parsed: unknown): string {
  const paths = getFilePathsFromParameters(name, parsed);
  if (paths.length > 0) return clip(paths[0], 80);
  const command = argCommand(parsed);
  if (command !== undefined) return clip(command, 80);
  if (typeof parsed === 'object' && parsed !== null) {
    const first = Object.values(parsed as Record<string, unknown>).find(
      (value): value is string => typeof value === 'string' && value.length > 0,
    );
    if (first !== undefined) return clip(first, 80);
  }
  return '';
}

function toolCallOf(block: ContentBlock): { id: string; name: string; parsed: unknown; rawArgs?: string } | undefined {
  if (block.type !== 'toolCall') return undefined;
  const name = typeof block.name === 'string' ? block.name : '';
  if (!name) return undefined;
  const rawArgs = typeof block.arguments === 'string' ? block.arguments : undefined;
  return {
    id: typeof block.id === 'string' ? block.id : '',
    name,
    parsed: parseToolArguments(block.arguments),
    rawArgs,
  };
}

function resultFirstLine(
  message: CompressionMessage,
  language: Language,
): { isError: boolean; line: string } | undefined {
  const texts = blocksOf(message)
    .filter((block) => block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0)
    .map((block) => block.text as string);
  if (texts.length === 0) return undefined;
  if (message.isError === true) {
    const line = extractErrorLine(texts.join('\n'), language);
    if (line.length > 0) return { isError: true, line };
  }
  for (const raw of texts) {
    const line = raw
      .split('\n')
      .map((part) => part.trim())
      .find((part) => part.length > 0);
    if (line !== undefined) return { isError: message.isError === true, line };
  }
  return undefined;
}

/** Walk the region once and collect every verbatim fact the checkpoint keeps. */
export function extractFacts(
  messages: readonly CompressionMessage[],
  language: Language,
  previousSummary?: string,
): CompressionFacts {
  const facts: CompressionFacts = {
    messageCount: messages.length,
    intents: [],
    files: new Map(),
    commands: [],
    errors: [],
    pendingTodos: [],
    completedTodos: new Set(),
    concepts: new Set(),
    dupCounts: new Map(),
    toolCallCount: 0,
    lastUserText: '',
    lastAssistantText: '',
    carried: previousSummary ? parseCheckpointSections(previousSummary) : new Map(),
  };
  const callsById = new Map<string, ToolCallInfo>();
  const errorRegexes = errorPatterns(language);
  const { checkbox, markers } = todoPatterns(language);
  const mergeCarriedSections = (text: string) => {
    for (const [key, items] of parseCheckpointSections(text)) {
      const existing = facts.carried.get(key) ?? [];
      for (const item of items) if (!existing.includes(item)) existing.push(item);
      facts.carried.set(key, existing);
    }
  };

  const rememberTodoLines = (text: string) => {
    checkbox.lastIndex = 0;
    for (const match of text.matchAll(checkbox)) {
      const item = match[2].trim();
      if (item.length === 0) continue;
      if (match[1] === ' ') {
        facts.completedTodos.delete(item);
        if (!facts.pendingTodos.includes(item)) facts.pendingTodos.push(item);
      } else {
        facts.completedTodos.add(item);
        const index = facts.pendingTodos.indexOf(item);
        if (index !== -1) facts.pendingTodos.splice(index, 1);
      }
    }
    for (const pattern of markers) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) {
        const item = match[1].trim();
        if (item.length > 0 && !facts.completedTodos.has(item) && !facts.pendingTodos.includes(item)) {
          facts.pendingTodos.push(item);
        }
      }
    }
  };

  const addFileAndCommandFacts = (name: string, parsed: unknown) => {
    const filePaths = getFilePathsFromParameters(name, parsed);
    for (const filePath of filePaths) {
      const entry = facts.files.get(filePath) ?? { reads: 0, writes: 0 };
      if (WRITE_TOOL.test(name)) entry.writes += 1;
      else entry.reads += 1;
      facts.files.set(filePath, entry);
      const extension = /\.([a-z0-9]{1,5})$/i.exec(filePath);
      if (extension !== null) facts.concepts.add(extension[1].toLowerCase());
    }
    const command = argCommand(parsed);
    if (command !== undefined) {
      facts.commands.push(command);
      for (const match of command.match(COMMAND_CONCEPTS) ?? []) facts.concepts.add(match.toLowerCase());
    }
  };

  for (const message of messages) {
    if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
      const summary = typeof message.summary === 'string' ? message.summary : textOf(message);
      if (summary.trim().length > 0) mergeCarriedSections(summary);
      continue;
    }

    if (message.role === 'bashExecution') {
      if (message.excludeFromContext === true) continue;
      const command = typeof message.command === 'string' ? message.command : '';
      const output = typeof message.output === 'string' ? message.output : '';
      if (command.trim().length > 0) facts.commands.push(command);
      rememberTodoLines(output);
      const exitCode = message.exitCode;
      const line = extractErrorLine(output, language);
      const matchedError = line.length > 0 && errorRegexes.some((pattern) => pattern.test(line));
      if (line.length > 0 && (matchedError || (typeof exitCode === 'number' && exitCode !== 0))) {
        const suffix = typeof exitCode === 'number' && exitCode !== 0 ? ` (exit ${exitCode})` : '';
        facts.errors.push(`bash: ${line}${suffix}`);
      } else if (typeof exitCode === 'number' && exitCode !== 0) {
        facts.errors.push(`bash: Command exited with code ${exitCode}`);
      }
      continue;
    }

    if (message.role === 'assistant') {
      const text = textOf(message);
      if (text.trim().length > 0) {
        facts.lastAssistantText = text;
        rememberTodoLines(text);
      }
      for (const block of blocksOf(message)) {
        const call = toolCallOf(block);
        if (!call) continue;
        facts.toolCallCount += 1;
        callsById.set(call.id, { name: call.name, parsed: call.parsed });

        addFileAndCommandFacts(call.name, call.parsed);
        const key = createToolSignature(call.name, call.parsed, call.rawArgs);
        const dup = facts.dupCounts.get(key) ?? { name: call.name, parsed: call.parsed, count: 0 };
        dup.count += 1;
        facts.dupCounts.set(key, dup);
      }
      continue;
    }

    if (message.role === 'toolResult') {
      // Codemode keeps the real tool calls in nestedCalls on the script result. They are not
      // separate model messages, so the top-level walk alone would miss their files and commands.
      const nested = message.nestedCalls as
        | { calls?: { name?: unknown; arguments?: unknown; status?: unknown; error?: unknown }[] }
        | undefined;
      for (const item of nested?.calls ?? []) {
        if (typeof item.name !== 'string' || !item.name) continue;
        const parsed = parseToolArguments(item.arguments);
        addFileAndCommandFacts(item.name, parsed);
        if (item.status === 'error' && typeof item.error === 'string' && item.error.trim().length > 0) {
          facts.errors.push(`${item.name}: ${extractErrorLine(item.error, language)}`);
        }
      }
      const result = resultFirstLine(message, language);
      if (result === undefined) continue;
      const isError = result.isError || errorRegexes.some((pattern) => pattern.test(result.line));
      if (!isError) continue;
      const call = message.toolCallId ? callsById.get(message.toolCallId) : undefined;
      const who = call?.name ?? message.toolName ?? 'tool';
      facts.errors.push(`${who}: ${result.line}`);
      continue;
    }

    if (message.role !== 'user' && message.role !== 'custom') continue;
    const text = textOf(message);
    if (text.trim().length === 0) continue;
    // Hidden custom messages (goal/plan instructions, peer hints) are still model context and
    // belong in the intents, but they should not replace the last visible turn as "current work".
    const hidden = message.role === 'custom' && message.display === false;
    if (!hidden || facts.lastUserText.trim().length === 0) facts.lastUserText = text;
    facts.intents.push(text);
    rememberTodoLines(text);
  }

  for (const command of facts.commands) facts.concepts.add(command.split(/\s+/)[0]?.toLowerCase() ?? '');
  return facts;
}

/** Merge carried checkpoint lines with fresh ones, deduped in order. */
function mergeCarried(facts: CompressionFacts, maxItems: number) {
  const carriedOf = (key: SectionKey) => facts.carried.get(key) ?? [];
  const dedupe = (lines: string[]): string[] => {
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const line of lines) {
      const key = line.toLowerCase().replace(/[^a-z0-9/\u4e00-\u9fff]/g, '');
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      merged.push(line);
    }
    return merged;
  };
  const withElision = (
    lines: string[],
    template: 'elidedIntents' | 'elidedErrors',
    t: (key: keyof (typeof i18n)['en']) => string,
  ): string[] => {
    if (lines.length <= maxItems) return lines;
    const kept = lines.slice(-Math.max(1, maxItems - 1));
    kept.unshift(t(template).replace('{n}', String(lines.length - kept.length)));
    return kept;
  };
  const mergeFileLines = (fresh: string[], carried: string[]): string[] => {
    const freshPaths = new Set(fresh.map((line) => line.split(/\s+[—-]\s+/)[0]?.trim() ?? line));
    const survivors = carried.filter((line) => {
      const path = line.split(/\s+[—-]\s+/)[0]?.trim() ?? line;
      return !freshPaths.has(path);
    });
    return [...fresh, ...survivors];
  };
  return { carriedOf, dedupe, withElision, mergeFileLines };
}

function renderSection(
  header: string,
  items: string[],
  t: (key: keyof (typeof i18n)['en']) => string,
  dropEmpty: boolean,
): string[] | null {
  const unique = [
    ...new Set(items.filter((item) => item !== undefined && item !== null && String(item).trim().length > 0)),
  ];
  if (dropEmpty && unique.length === 0) return null;
  const body = unique.length === 0 ? [t('none')] : unique.map((item) => `- ${item}`);
  return [`## ${header}`, ...body, ''];
}

interface ComposeOptions extends ResolvedCompressionConfig {
  sectionCap?: number;
  itemChars?: number;
  dropEmpty?: boolean;
}

/** Compose the deterministic checkpoint summary. */
export function composeSummary(facts: CompressionFacts, options: ComposeOptions): string {
  const {
    maxItems,
    maxItemChars,
    language,
    dedup,
    purgeErrors,
    protectedTools,
    protectedFilePatterns,
    sectionCap = maxItems,
    itemChars = maxItemChars,
    dropEmpty = false,
  } = options;
  const t = (key: keyof (typeof i18n)['en']) => i18n[language][key];
  const { carriedOf, dedupe, withElision, mergeFileLines } = mergeCarried(facts, sectionCap);

  const intents = dedupe([...carriedOf('intent'), ...facts.intents.map((text) => clip(text, itemChars))]);
  const intentItems = withElision(intents, 'elidedIntents', t);

  const conceptItems = dedupe([...carriedOf('concepts'), ...facts.concepts]);

  const rankedFiles = [...facts.files.entries()]
    .map(([filePath, ops], index) => ({
      path: filePath,
      ops,
      index,
      isProtected: isFilePathProtected([filePath], protectedFilePatterns) ? 1 : 0,
      written: ops.writes > 0 ? 1 : 0,
      total: ops.reads + ops.writes,
    }))
    .sort((a, b) => b.isProtected - a.isProtected || b.written - a.written || b.total - a.total || a.index - b.index);
  const freshFileItems = rankedFiles.map(({ path, ops }) =>
    clip(
      `${path} — ${ops.writes > 0 ? `W×${ops.writes}${ops.reads > 0 ? ` R×${ops.reads}` : ''}` : `R×${ops.reads}`}`,
      itemChars,
    ),
  );
  const fileItems = dedupe(mergeFileLines(freshFileItems, carriedOf('files'))).slice(0, sectionCap);

  const errorItems = dedupe([...carriedOf('errors'), ...facts.errors.map((line) => clip(line, itemChars))]);
  const errorLines = (purgeErrors ? withElision(errorItems, 'elidedErrors', t) : errorItems).slice(0, sectionCap);

  const noneLabels = new Set<string>([i18n.en.none, i18n.zh.none]);
  const completedKeys = new Set(
    [...facts.completedTodos].map((item) => item.toLowerCase().replace(/[^a-z0-9/\u4e00-\u9fff]/g, '')),
  );
  const carriedTodos = carriedOf('todos').filter((item) => {
    if (noneLabels.has(item.trim())) return false;
    const key = item.toLowerCase().replace(/[^a-z0-9/\u4e00-\u9fff]/g, '');
    return !completedKeys.has(key);
  });
  const todoItems = dedupe([...carriedTodos, ...facts.pendingTodos.map((item) => clip(item, itemChars))]).slice(
    0,
    sectionCap,
  );

  const currentItems: string[] = [];
  if (facts.lastUserText.trim().length > 0) currentItems.push(clip(facts.lastUserText, itemChars));
  if (facts.lastAssistantText.trim().length > 0) {
    currentItems.push(
      clip(
        facts.lastAssistantText
          .split('\n')
          .filter((line) => line.trim().length > 0)
          .slice(0, 2)
          .join(' / '),
        itemChars,
      ),
    );
  }

  const nextItem = todoItems.length > 0 ? todoItems[todoItems.length - 1] : t('none');

  const contextItems = [...carriedOf('context')];
  if (facts.commands.length > 0 && sectionCap >= 3) {
    const recentCommands: string[] = [];
    const seenCommands = new Set<string>();
    for (let i = facts.commands.length - 1; i >= 0 && recentCommands.length < 3; i -= 1) {
      const clipped = clip(facts.commands[i], Math.min(itemChars, 100));
      if (clipped.length === 0 || seenCommands.has(clipped)) continue;
      seenCommands.add(clipped);
      recentCommands.unshift(clipped);
    }
    if (recentCommands.length > 0) {
      contextItems.push(t('recentCommands').replace('{commands}', recentCommands.join(' | ')));
    }
  }
  if (dedup) {
    for (const dup of facts.dupCounts.values()) {
      if (dup.count < 2) continue;
      if (isToolNameProtected(dup.name, protectedTools)) continue;
      const args = argDisplay(dup.name, dup.parsed);
      contextItems.push(
        t('dedupNote').replace('{tool}', dup.name).replace('{args}', args).replace('{n}', String(dup.count)),
      );
    }
  }
  contextItems.push(
    t('contextNote').replace('{messages}', String(facts.messageCount)).replace('{calls}', String(facts.toolCallCount)),
  );

  const blocks = [
    renderSection(SECTIONS.intent, intentItems, t, dropEmpty),
    renderSection(SECTIONS.concepts, conceptItems, t, dropEmpty),
    renderSection(SECTIONS.files, fileItems, t, dropEmpty),
    renderSection(SECTIONS.errors, errorLines, t, dropEmpty),
    renderSection(SECTIONS.todos, todoItems, t, dropEmpty),
    renderSection(SECTIONS.current, currentItems, t, dropEmpty),
    renderSection(SECTIONS.next, [nextItem], t, dropEmpty),
    renderSection(SECTIONS.context, contextItems, t, dropEmpty),
  ];
  return blocks
    .filter((section): section is string[] => section !== null)
    .map((section) => section.join('\n'))
    .join('\n')
    .trim();
}

/** Last-resort shape when even the small attempt exceeds the budget. */
function composeTerse(
  facts: CompressionFacts,
  t: (key: keyof (typeof i18n)['en']) => string,
  itemChars: number,
): string {
  const files = [...facts.files.keys()].slice(0, 12).join(', ');
  const lastError =
    facts.errors.length > 0 ? clip(facts.errors[facts.errors.length - 1], Math.min(itemChars, 120)) : t('none');
  const next =
    facts.pendingTodos.length > 0
      ? clip(facts.pendingTodos[facts.pendingTodos.length - 1], Math.min(itemChars, 120))
      : t('none');
  const carriedIntents = (facts.carried.get('intent') ?? [])
    .slice(0, 3)
    .map((line) => clip(line, Math.min(itemChars, 100)));
  const lines = [
    t('terseHeader').replace('{messages}', String(facts.messageCount)).replace('{calls}', String(facts.toolCallCount)),
    `Request: ${clip(facts.lastUserText || carriedIntents[0] || t('none'), 160)}`,
    files.length > 0 ? `Files: ${files}` : `Files: ${t('none')}`,
    `Errors: ${lastError}`,
    `Next: ${next}`,
    ...carriedIntents.map((line) => `Prior: ${line}`),
  ];
  return lines.join('\n').trim();
}

/** Deterministically summarize one compaction region under its token budget. */
export function summarizeDeterministically(
  input: { messages: readonly CompressionMessage[]; previousSummary?: string },
  config: ResolvedCompressionConfig,
): string {
  const facts = extractFacts(input.messages, config.language, input.previousSummary);
  const regionTokens =
    input.messages.reduce((total, message) => total + estimateMessageTokens(message, config.tokenEstimate), 0) +
    (input.previousSummary ? estimateTextTokens(input.previousSummary, config.tokenEstimate) : 0);
  const targetTokens = Math.max(64, Math.min(config.maxSummaryTokens, Math.floor(regionTokens * 0.45)));
  const estimate = (text: string) => estimateTextTokens(text, config.tokenEstimate);
  const t = (key: keyof (typeof i18n)['en']) => i18n[config.language][key];

  const attempts = [
    () => composeSummary(facts, config),
    () => composeSummary(facts, { ...config, sectionCap: 3, itemChars: 80, dropEmpty: true }),
    () => composeSummary(facts, { ...config, sectionCap: 2, itemChars: 60, dropEmpty: true }),
    () => composeTerse(facts, t, config.maxItemChars),
  ];

  let text = attempts[0]();
  for (const attempt of attempts.slice(1)) {
    if (estimate(text) <= targetTokens) break;
    text = attempt();
  }
  if (estimate(text) > targetTokens) {
    const points = Array.from(text);
    const floor = Math.min(points.length, 40);
    let lo = floor;
    let hi = points.length;
    let best = points.slice(0, floor).join('').trim();
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = points.slice(0, mid).join('').trim();
      if (estimate(candidate) <= targetTokens) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    text = best;
  }
  return text;
}
