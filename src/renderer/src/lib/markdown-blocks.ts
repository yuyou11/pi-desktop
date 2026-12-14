// A long reply arrives as one growing markdown string. Parsing it in one pass on every streaming update
// is quadratic in the reply length, and streamed text is animated per character, so a long reply is
// rendered as independent blocks: the blocks that already settled keep their parsed tree, and only the
// block that is still growing is parsed again. A split is only made where a blank line cannot change how
// the text around it renders (never inside a code fence, display math, loose list, quote, table or
// indented code), so the result is the same as parsing the whole text at once.

/** Below this length a reply is parsed in one pass: splitting costs more than it saves. */
export const MARKDOWN_BLOCK_MIN_CHARS = 1200;

/** Blocks smaller than this are grouped with their neighbours: one parser instance per tiny paragraph costs more than it saves. */
const MIN_BLOCK_CHARS = 200;

/**
 * A line that continues the block before it, so a blank line in front of it is not a block boundary:
 * a list item, because a loose list would otherwise be split and restart its numbering.
 */
const CONTINUES_BLOCK = /^ {0,3}(?:[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$))/;

/** A blockquote run keeps its blanks, so a quote that continues after one is not a new block. */
const QUOTE_START = /^ {0,3}>/;

/** Four spaces or a tab starts an indented code block, which a blank line may sit inside (a list item's code). */
const INDENTED_CODE = /^(?: {4}|\t)/;

/** Link reference definitions resolve across the whole document, so a split could leave `[label]` unresolved. */
const LINK_DEFINITION = /^ {0,3}\[[^\]]*\]:/m;

/** True when the text defines a link reference, which only the whole document can resolve. */
export function hasLinkReferenceDefinitions(text: string): boolean {
  return LINK_DEFINITION.test(text);
}

const FENCE = /^(`{3,}|~{3,})/;

const QUOTE_MARKER = /^ {0,3}>[ \t]?/;

/** The line with any blockquote markers removed, so a fence or display math inside a quote is still seen. */
function stripQuotes(line: string): string {
  let bare = line;
  for (let marker = QUOTE_MARKER.exec(bare); marker; marker = QUOTE_MARKER.exec(bare))
    bare = bare.slice(marker[0].length);
  return bare;
}

function closesFence(bare: string, fence: string): boolean {
  const marker = bare.trimEnd();
  return marker.length >= fence.length && marker === fence[0].repeat(marker.length);
}

/**
 * Group the blocks greedily up to `MIN_BLOCK_CHARS`. Grouping only depends on the text before a block, so
 * appending to a live reply never changes how the blocks already on screen were grouped (and re-keyed).
 */
function groupBlocks(blocks: string[]): string[] {
  const grouped: string[] = [];
  let group = '';
  for (const block of blocks) {
    group = group ? `${group}\n\n${block}` : block;
    if (group.length >= MIN_BLOCK_CHARS) {
      grouped.push(group);
      group = '';
    }
  }
  if (group) grouped.push(group);
  return grouped;
}

/** A live reply that defines link references cannot be split, so it updates at a slower pace. */
export const MARKDOWN_LINK_DEFINITION_RENDER_MS = 500;

/** Split at the safe boundaries in `text`; the whole-document fallbacks are handled by callers. */
function splitBlocks(text: string): string[] {
  const lines = text.split('\n');
  const blocks: string[] = [];
  let block: string[] = [];
  let fence: string | null = null;
  let displayMath = false;
  let lastNonBlank = '';

  const flush = () => {
    const joined = block.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
    if (joined) blocks.push(joined);
    block = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    block.push(line);
    const bare = stripQuotes(line).trimStart();
    if (fence) {
      if (closesFence(bare, fence)) fence = null;
      continue;
    }
    const opening = FENCE.exec(bare);
    if (opening) {
      fence = opening[1];
      continue;
    }
    if (displayMath) {
      if (bare.trimEnd().endsWith('$$')) displayMath = false;
      continue;
    }
    if (bare.startsWith('$$')) {
      // `$$…$$` on one line is complete; otherwise the whole `$$` block stays together.
      if (!(bare.length > 2 && bare.trimEnd().endsWith('$$'))) displayMath = true;
      continue;
    }
    if (line.trim()) {
      lastNonBlank = line;
      continue;
    }
    let next = i + 1;
    while (next < lines.length && !lines[next].trim()) next += 1;
    if (next >= lines.length) continue;
    const after = lines[next];
    if (CONTINUES_BLOCK.test(after) || INDENTED_CODE.test(after)) continue;
    if (QUOTE_START.test(after) && QUOTE_START.test(lastNonBlank)) continue;
    flush();
  }
  flush();
  return groupBlocks(blocks);
}

/**
 * Split markdown into blocks that can be parsed separately with the same result.
 * Returns `[text]` whenever the text is short or contains something that spans blocks.
 */
export function splitMarkdown(text: string): string[] {
  if (text.length < MARKDOWN_BLOCK_MIN_CHARS || hasLinkReferenceDefinitions(text)) return [text];
  return splitBlocks(text);
}

export interface MarkdownBlockState {
  /** The text the blocks were split from. */
  text: string;
  blocks: string[];
  /** False while the text is still rendered as one block (short text or link references). */
  split: boolean;
}

/**
 * Split a reply that only ever grows at the end: the blocks before the last one are safe
 * boundaries that appending text cannot change, so they are kept as they are and only the last
 * block is split again with the new tail. Replaced text falls back to a full split.
 */
export function splitMarkdownIncremental(text: string, previous?: MarkdownBlockState): MarkdownBlockState {
  if (previous?.text === text) return previous;
  if (text.length < MARKDOWN_BLOCK_MIN_CHARS || hasLinkReferenceDefinitions(text))
    return { text, blocks: [text], split: false };
  if (!previous?.split || !text.startsWith(previous.text)) return { text, blocks: splitBlocks(text), split: true };
  const last = previous.blocks[previous.blocks.length - 1];
  const start = last ? previous.text.lastIndexOf(last) : -1;
  if (start < 0) return { text, blocks: splitBlocks(text), split: true };
  const tail = previous.text.slice(start) + text.slice(previous.text.length);
  return { text, blocks: [...previous.blocks.slice(0, -1), ...splitBlocks(tail)], split: true };
}

/**
 * True when a code node's markdown source is a fenced block without its closing fence.
 * Indented code (which has no fence) returns false; the caller checks that nothing follows the node.
 */
export function isUnclosedFence(source: string): boolean {
  const lines = source.split('\n');
  const opening = FENCE.exec(stripQuotes(lines[0] ?? '').trimStart());
  if (!opening) return false;
  for (let i = 1; i < lines.length; i += 1) {
    if (closesFence(stripQuotes(lines[i]).trimStart(), opening[1])) return false;
  }
  return true;
}
