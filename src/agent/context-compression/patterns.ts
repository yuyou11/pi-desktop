// Globs, tool-call signatures and file paths for deterministic context compression.
// Tool-name protection keeps dsh-dcp's substring semantics for plain names (`write` matches
// `fs.write`) and switches to glob matching when the pattern contains `*` or `?`.

const PRIMARY_PATH_KEYS = ['file_path', 'filePath', 'absolute_path', 'notebook_path', 'path'];
const FALLBACK_PATH_KEYS = ['glob', 'pattern'];
const GLOB_CHARS = /[*?]/;

function normalizePath(input: string): string {
  return String(input).replaceAll('\\', '/');
}

function escapeRegExpChar(ch: string): string {
  return /[\\.^$+{}()|[\]]/.test(ch) ? `\\${ch}` : ch;
}

/** Match a path or tool name against `**` + `/`, `**`, `*` and `?`. */
export function matchesGlob(inputPath: string, pattern: string): boolean {
  if (!pattern) return false;
  const input = normalizePath(inputPath);
  const pat = normalizePath(pattern);
  let regex = '^';
  for (let i = 0; i < pat.length; i += 1) {
    const ch = pat[i];
    if (ch === '*') {
      const next = pat[i + 1];
      if (next === '*') {
        const after = pat[i + 2];
        if (after === '/') {
          regex += '(?:.*/)?';
          i += 2;
          continue;
        }
        regex += '.*';
        i += 1;
        continue;
      }
      regex += '[^/]*';
      continue;
    }
    if (ch === '?') {
      regex += '[^/]';
      continue;
    }
    if (ch === '/') {
      regex += '/';
      continue;
    }
    regex += escapeRegExpChar(ch);
  }
  regex += '$';
  return new RegExp(regex).test(input);
}

/** Check whether a tool name is protected by `protectedTools`. */
export function isToolNameProtected(toolName: string, patterns: readonly string[] = []): boolean {
  if (!toolName || !Array.isArray(patterns) || patterns.length === 0) return false;
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.length === 0) continue;
    if (GLOB_CHARS.test(pattern)) {
      if (matchesGlob(toolName, pattern)) return true;
    } else if (toolName === pattern || toolName.includes(pattern)) {
      return true;
    }
  }
  return false;
}

/** Parse a tool call's arguments when a session stored them as JSON text. */
export function parseToolArguments(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Extract unique non-empty file paths from one tool call's arguments. */
export function getFilePathsFromParameters(toolName: string, parsed: unknown): string[] {
  if (typeof parsed !== 'object' || parsed === null) return [];
  const params = parsed as Record<string, unknown>;
  const paths: string[] = [];
  const lowerTool = toolName.toLowerCase();

  // apply_patch / patch embedded headers (OpenAI patch and unified diff).
  if (lowerTool === 'apply_patch' || lowerTool === 'patch' || lowerTool.endsWith('.apply_patch')) {
    for (const field of ['patchText', 'patch', 'input']) {
      const text = params[field];
      if (typeof text !== 'string' || text.length === 0) continue;
      const opRegex = /\*\*\* (?:Add|Delete|Update) File:\s*([^\n\r]+)/g;
      let match: RegExpExecArray | null;
      while ((match = opRegex.exec(text)) !== null) {
        const p = match[1].trim();
        if (p.length > 0) paths.push(p);
      }
      const diffRegex = /^\+\+\+ b\/([^\n\r]+)/gm;
      while ((match = diffRegex.exec(text)) !== null) {
        const p = match[1].trim();
        if (p.length > 0 && p !== '/dev/null') paths.push(p);
      }
    }
  }

  // multiedit top-level path and nested edits array.
  if (lowerTool.includes('multiedit') && Array.isArray(params.edits)) {
    for (const key of PRIMARY_PATH_KEYS) {
      const value = params[key];
      if (typeof value === 'string' && value.length > 0) {
        paths.push(value);
        break;
      }
    }
    for (const edit of params.edits) {
      if (typeof edit !== 'object' || edit === null) continue;
      const entry = edit as Record<string, unknown>;
      for (const key of PRIMARY_PATH_KEYS) {
        const value = entry[key];
        if (typeof value === 'string' && value.length > 0) {
          paths.push(value);
          break;
        }
      }
    }
  }

  // Standard single-path keys.
  for (const key of PRIMARY_PATH_KEYS) {
    const value = params[key];
    if (typeof value === 'string' && value.length > 0) {
      paths.push(value);
      break;
    }
  }

  // Search roots/globs only when no concrete file path was found.
  if (paths.length === 0) {
    for (const key of FALLBACK_PATH_KEYS) {
      const value = params[key];
      if (typeof value === 'string' && value.length > 0) {
        paths.push(value);
        break;
      }
    }
  }

  return [...new Set(paths)].filter((p) => p.length > 0);
}

/** Check whether any file path matches `protectedFilePatterns`. */
export function isFilePathProtected(filePaths: readonly string[], patterns: readonly string[] = []): boolean {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return false;
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  for (const filePath of filePaths) {
    for (const pattern of patterns) {
      if (typeof pattern !== 'string' || pattern.length === 0) continue;
      if (matchesGlob(filePath, pattern)) return true;
      if (!normalizePath(pattern).includes('/') && matchesGlob(filePath, `**/${pattern}`)) return true;
    }
  }
  return false;
}

/** Combined tool-name and file protection check. */
export function isToolProtected(
  toolName: string,
  parsed: unknown,
  protectedTools: readonly string[] = [],
  protectedFilePatterns: readonly string[] = [],
): boolean {
  if (isToolNameProtected(toolName, protectedTools)) return true;
  return isFilePathProtected(getFilePathsFromParameters(toolName, parsed), protectedFilePatterns);
}

function canonicalize(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    const entry = input[key];
    if (entry !== undefined && entry !== null) out[key] = canonicalize(entry);
  }
  return out;
}

/** Canonical dedup signature: identical calls with reordered or omitted fields match. */
export function createToolSignature(toolName: string, parsed: unknown, rawArgs?: string): string {
  if (parsed === undefined) return `${toolName}\u0000${String(rawArgs ?? '')}`;
  return `${toolName}\u0000${JSON.stringify(canonicalize(parsed))}`;
}
