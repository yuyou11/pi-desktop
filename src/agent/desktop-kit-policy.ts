// Command safety policy for the desktop kit: which tools are read-only, which shell
// commands are harmless inspection, and which need a permission decision.
import { resolve } from 'node:path';
import type { SessionKind } from '@shared/protocol';
import { TODO_TOOL } from '@shared/todo-message';
import { PERSONA_MANAGE_TOOL } from '@shared/personas';
import { KB_LIST_TOOL, KB_SEARCH_TOOL } from '@shared/knowledge';
import { commandPaths, contains } from './work-scope';

export const READ_ONLY_TOOLS = new Set([
  'read',
  'grep',
  'find',
  'ls',
  TODO_TOOL,
  'pidesk_goal_result',
  'pidesk_exit_plan_mode',
  'pidesk_ask_question',
  'pidesk_task',
  'pidesk_bg_output',
  'pidesk_bg_kill',
  'tool_search',
  'codemode',
  // Nothing here changes anything: a suggestion is only shown to the user, and the session tools below only look.
  'pidesk_suggest_task',
  'pidesk_list_sessions',
  'pidesk_read_session',
  'pidesk_search_session',
  KB_SEARCH_TOOL,
  KB_LIST_TOOL,
  // Only adds names to the Files panel.
  'pidesk_present_files',
  // Only changes the label shown in the session list.
  'pidesk_rename_session',
  // Only writes the project's notes, which the user sees and edits on the Projects page.
  'pidesk_remember',
  PERSONA_MANAGE_TOOL,
  // Look things up on the public web; the fetch refuses local and private network addresses.
  'pidesk_web_search',
  'pidesk_web_fetch',
]);
export const EDIT_TOOLS = new Set(['edit', 'write']);
export const SHELL_TOOL_NAMES: ReadonlySet<string> = new Set(['bash', 'powershell', 'pidesk_bg_shell']);
/** Built-in file tools whose `path` argument must stay out of protected app folders. */
export const PATH_TOOL_NAMES = new Set(['read', 'grep', 'find', 'ls', 'edit', 'write']);

/** Relative path-looking tokens in a shell command, for the protected-path gate. */
const RELATIVE_PATH_TOKEN = /(?:^|[\s"'=(<>|;&,])((?:\.{1,2}[\\/]|[A-Za-z0-9_@%+.-]+[\\/])[^\s"'<>|;&)(,]*)/g;

/** True when a path is inside a protected folder, or is a folder containing one (a recursive search would enter it). */
export function overlapsProtected(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => contains(root, path) || contains(path, root));
}

/** Paths a shell command can reach, including plain relative paths `commandPaths` does not keep. */
export function commandPathTargets(command: string, base: string): string[] {
  const targets = commandPaths(command, base, true);
  for (const match of command.matchAll(RELATIVE_PATH_TOKEN)) {
    const token = match[1].replace(/[.:]+$/, '');
    if (!token || token.startsWith('~') || token.includes('://')) continue;
    targets.push(resolve(base, token));
  }
  return targets;
}

// Commands that only inspect state. Anything else (including running tests) counts as execution.
const SAFE_COMMANDS = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'ls',
  'pwd',
  'tree',
  'find',
  'grep',
  'rg',
  'fd',
  'echo',
  'which',
  'file',
  'stat',
  'du',
  'df',
  'date',
  'uname',
  'whoami',
  'printenv',
  'sort',
  'uniq',
  'cut',
  'diff',
  // Moving the shell changes nothing on disk; what runs after it is judged on its own.
  'cd',
  'pushd',
  'popd',
  'realpath',
  'dirname',
  'basename',
]);
const SAFE_GIT = new Set(['status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'ls-files', 'blame', 'remote']);
const RISKY = [
  /\bgit\s+push\b/,
  /\bgh\s+(pr\s+(create|merge|close)|release|repo\s+delete)\b/,
  /\bnpm\s+publish\b/,
  /\brm\s+-[a-z]*r/i,
  /\bsudo\b/,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\b/,
  /\bchmod\s+(-R\s+)?777\b/,
  /\b(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b/,
  /\bmkfs\b/,
  /\bdd\s+if=/,
  /\bgit\s+checkout\s+--\s/,
];
// Work runs in the user's own folders, so dangerous file movement and network sends need a
// confirmation when no real review model is available (the offline demo is the only such case).
const WORK_RISKY = [
  /\b(rm|rmdir|mv|del|erase|unlink|shred|truncate)\b/,
  /\bfind\b.*-delete\b/,
  /\b(scp|rsync|sftp|ftp)\b/,
  /\b(curl|wget)\b.*(-X\s*(POST|PUT|PATCH|DELETE)|--data|\s-d\s|\s-F\s|--upload-file|\s-T\s)/,
  /\b(sendmail|mail|mutt)\b/,
];
export const isRiskyCommand = (command: string, profile: SessionKind = 'code') =>
  RISKY.some((r) => r.test(command)) || (profile === 'work' && WORK_RISKY.some((r) => r.test(command)));

/** Commands that a PR watcher may run without another permission decision. */
const PR_AUTOMATION_COMMANDS = new Set(['git', 'gh', 'glab']);
const PR_AUTOMATION_NEUTRAL = new Set(['cd', 'pushd', 'popd']);

/**
 * A PR watcher is trusted only for a command made entirely of git/forge CLI steps.
 * Shell expansion, redirection and arbitrary commands stay behind the normal gate.
 */
export function isPrAutomationCommand(command: string): boolean {
  const bare = command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  if (/[>`$()]/.test(bare)) return false;
  // Backgrounding is not part of a PR operation; && and || are ordinary step separators.
  if (bare.replace(/&&|\|\|/g, '').includes('&')) return false;
  const segments = bare
    .split(/&&|\|\||;|\||\r?\n/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  let hasCli = false;
  for (const segment of segments) {
    const executable = segment.split(/\s+/)[0]?.toLowerCase();
    if (PR_AUTOMATION_COMMANDS.has(executable)) hasCli = true;
    else if (!PR_AUTOMATION_NEUTRAL.has(executable)) return false;
  }
  return hasCli;
}

/** `git` subcommands whose *flags* can write: judged by argument, not just the subcommand name. */
function isReadOnlyGit(args: string[]): boolean {
  const sub = args[0] ?? '';
  const rest = args.slice(1);
  switch (sub) {
    case 'branch': {
      // -d/-D delete, -m/-M move, -c/-C copy, -f force, -u/--set-upstream-to edits config.
      const writes = rest.some(
        (arg) =>
          /^(-d|-D|-m|-M|-c|-C|-f|-u|--delete|--move|--copy|--force)$/.test(arg) ||
          arg.startsWith('--set-upstream-to') ||
          arg.startsWith('--unset-upstream') ||
          arg.startsWith('--edit-description'),
      );
      if (writes) return false;
      // A positional name creates a branch; with a filter flag the positionals are data.
      const filters = /(^|\s)--(contains|merged|no-merged|points-at)(\s|=|$)/.test(rest.join(' '));
      const positional = rest.filter((arg) => !arg.startsWith('-'));
      return filters || positional.length === 0;
    }
    case 'remote': {
      const action = rest.find((arg) => !arg.startsWith('-')) ?? '';
      return !['add', 'remove', 'rm', 'rename', 'set-url', 'set-head', 'set-branches', 'prune', 'update'].includes(
        action,
      );
    }
    case 'log':
    case 'diff':
    case 'show':
      return !rest.some((arg) => arg.startsWith('--output'));
    default:
      return true;
  }
}

/** `find` writes through action flags; a name-only check would call these read-only. */
const FIND_WRITES = /(^|[\s=])-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)(\s|=|$)/;

/**
 * Whether one command segment only inspects state. The check stays deliberately
 * conservative and looks at arguments too: `find . -delete`, `git branch -D` and
 * `sort -o out` read like inspection by command name but change files or config.
 */
function isReadOnlySegment(segment: string): boolean {
  const [cmd, ...args] = segment.split(/\s+/).filter(Boolean);
  if (!cmd) return true;
  switch (cmd) {
    case 'git':
      return SAFE_GIT.has(args[0] ?? '') && isReadOnlyGit(args);
    case 'sed':
      // `-i` / `-i.bak` / `--in-place=.bak` all write in place.
      return !/(^|[\s])(-i|--in-place)([.=]|\s|$)/.test(segment);
    case 'find':
      return !FIND_WRITES.test(segment);
    case 'sort':
      return !/(^|[\s])(-o|--output)/.test(segment);
    case 'uniq':
      // `uniq INPUT OUTPUT` writes its second positional argument.
      return args.filter((arg) => !arg.startsWith('-')).length <= 1;
    case 'tree':
      return !/(^|[\s])(-o|--output)/.test(segment);
    case 'date':
      return !/(^|[\s])(-s|--set)/.test(segment);
    case 'rg':
      return !/(^|[\s])--pre(\s|=|$)/.test(segment);
    case 'less':
      // less can write a log file with -o/-O.
      return !/(^|[\s])(-o|-O|--log-file|--LOG-FILE)/.test(segment);
    case 'fd':
      return !/(^|[\s])(-x|--exec|-X|--exec-batch)/.test(segment);
    default:
      return SAFE_COMMANDS.has(cmd);
  }
}

export function isReadOnlyCommand(command: string): boolean {
  // Blank out quoted arguments so operators inside them (grep "a\|b") are not treated as pipes.
  const bare = command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  if (/[>`]|\$\(/.test(bare)) return false;
  return bare
    .split(/&&|\|\||;|\|/)
    .map((s) => s.trim())
    .filter(Boolean)
    .every((seg) => isReadOnlySegment(seg));
}
export const commandKey = (command: string) => command.trim().split(/\s+/).slice(0, 2).join(' ');
