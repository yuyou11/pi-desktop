// Reading pi session JSONL files back for the transcript UI and for the session's
// own search: excerpts, recent messages, and the header used for CLI import.
import fs from 'node:fs';
import { decodeUserContent } from '@shared/attachments';
import { decodeCommandMessage, isCommandMessage } from '@shared/command-message';
import { decodePeerMessage, isPeerMessage } from '@shared/peer-message';
import { decodePrEvent, isPrEvent } from '@shared/pr-event';
import { decodeTaskMessage, isTaskMessage } from '@shared/task-message';
import type { ImportableSession } from '@shared/protocol';

export function isPlainUserMessage(message: string): boolean {
  return (
    !!message.trim() &&
    !isPeerMessage(message) &&
    !isPrEvent(message) &&
    !isCommandMessage(message) &&
    !isTaskMessage(message)
  );
}

export interface TranscriptLine {
  role: 'user' | 'assistant' | 'toolResult';
  text: string;
}

/** Enough of a match to recognise it, without flooding the context the rebuild just cleared. */
const SNIPPET_BEFORE = 120;
const SNIPPET_AFTER = 260;
const TOOL_RESULT_CHARS = 600;

/** One line describing a tool call, including the argument that makes it findable again. */
function describeToolCall(block: { name?: string; arguments?: unknown }): string {
  const args =
    block.arguments && typeof block.arguments === 'object' ? (block.arguments as Record<string, unknown>) : {};
  const where = args.path ?? args.file_path ?? args.command ?? args.pattern ?? args.query;
  return `${block.name ?? 'tool'}(${typeof where === 'string' ? where : ''})`;
}

/** Everything one message contributed, so a search can match file paths and command lines too. */
function searchableText(message: { role: string; content?: unknown; toolName?: string }): string {
  const blocks: any[] = Array.isArray(message.content) ? message.content : [];
  const body = typeof message.content === 'string' ? message.content : '';
  if (message.role === 'user') {
    const text = decodeUserContent(message.content).text;
    return text.startsWith('[pi-desktop]') ? '' : text;
  }
  if (message.role === 'toolResult') {
    const text =
      body ||
      blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
    return `${message.toolName ?? 'tool'}: ${text.slice(0, TOOL_RESULT_CHARS)}`;
  }
  return [
    body,
    ...blocks.filter((b) => b.type === 'text').map((b) => b.text),
    ...blocks.filter((b) => b.type === 'toolCall').map(describeToolCall),
  ]
    .filter(Boolean)
    .join('\n');
}

/** The text around a match, on one line, marked so the model knows it is an excerpt. */
function snippet(text: string, at: number, length: number): string {
  const from = Math.max(0, at - SNIPPET_BEFORE);
  const piece = text
    .slice(from, Math.min(text.length, at + length + SNIPPET_AFTER))
    .replace(/\s+/gu, ' ')
    .trim();
  return `${from > 0 ? '…' : ''}${piece}${at + length + SNIPPET_AFTER < text.length ? '…' : ''}`;
}

/**
 * The messages of a session file that mention `query`, newest last, including tool calls and their
 * output: this is what a session reads when its own context was rebuilt from a handoff card.
 */
export function searchTranscript(file: string, query: string, limit: number): TranscriptLine[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const found: TranscriptLine[] = [];
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const entry = JSON.parse(line);
      const message = entry.type === 'message' ? entry.message : null;
      const role = message?.role;
      if (role !== 'user' && role !== 'assistant' && role !== 'toolResult') continue;
      const text = searchableText(message);
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      found.push({ role, text: snippet(text, at, needle.length) });
    }
  } catch {
    // A file that is half-written or gone simply has no readable history.
  }
  // The most recent matches are the ones that usually matter.
  return found.slice(-Math.max(1, Math.min(limit, 20)));
}

/** The text of the last `limit` user and assistant messages in a pi session file; tool traffic is left out. */
export function readTranscript(file: string, limit: number): TranscriptLine[] {
  const out: TranscriptLine[] = [];
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const entry = JSON.parse(line);
      const message = entry.type === 'message' ? entry.message : null;
      if (message?.role !== 'user' && message?.role !== 'assistant') continue;
      const blocks: any[] = Array.isArray(message.content) ? message.content : [];
      let text =
        typeof message.content === 'string'
          ? message.content
          : blocks
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join('');
      if (message.role === 'user') {
        text = decodeUserContent(message.content).text;
        if (text.startsWith('[pi-desktop]')) continue;
        const peer = decodePeerMessage(text);
        if (peer) text = `(message from session "${peer.fromTitle}") ${peer.text}`;
        // A turn the PR watcher started reads as what happened, not as a wall of instructions.
        const event = decodePrEvent(text);
        if (event) text = `(PR #${event.num} · ${event.summary}) ${event.instruction ?? ''}`.trim();
        const command = decodeCommandMessage(text);
        if (command) text = `(/${command.name}) ${command.prompt}`;
        const task = decodeTaskMessage(text);
        if (task) text = task.prompt;
      } else if (!text) {
        const tools = blocks.filter((b) => b.type === 'toolCall').map((b) => b.name);
        if (!tools.length) continue;
        text = `[used tools: ${[...new Set(tools)].join(', ')}]`;
      }
      out.push({ role: message.role, text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text });
    }
  } catch {
    // A file that is half-written or gone simply has no readable history.
  }
  return out.slice(-limit);
}

export function readSessionHeader(file: string): Omit<ImportableSession, 'file'> | null {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const header = JSON.parse(lines[0]);
    if (header.type !== 'session' || !header.cwd) return null;
    let firstPrompt: string | null = null,
      name: string | null = null;
    for (const line of lines.slice(1, 400)) {
      const e = JSON.parse(line);
      if (e.type === 'session_info' && e.name) name = e.name;
      if (!firstPrompt && e.type === 'message' && e.message?.role === 'user') {
        const c = e.message.content;
        firstPrompt =
          typeof c === 'string'
            ? c
            : (c || [])
                .filter((x: any) => x.type === 'text')
                .map((x: any) => x.text)
                .join('');
      }
    }
    return { cwd: header.cwd, id: header.id, name, firstPrompt, mtime: fs.statSync(file).mtimeMs };
  } catch {
    return null;
  }
}
