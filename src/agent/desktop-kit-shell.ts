// Internal shell tool wiring for the desktop kit: keeps pi's bash definition, adds a
// workdir argument, and reports the shared shell's folder without touching pi itself.
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { QuestionAnswer, ShellSessionMode } from '@shared/protocol';
import { Type } from 'typebox';
import { commandInFolder, type ShellCommands } from './shell-session';

export function workdirOf(base: string, workdir: string | undefined): string | undefined {
  const wanted = typeof workdir === 'string' ? workdir.trim() : '';
  // A model that leaves the optional argument out can still send `null`, which reaches us as the
  // string "null" (the harness stringifies optional parameters). Neither of those names a folder.
  if (!wanted || wanted === 'null' || wanted === 'undefined') return undefined;
  const folder = resolve(base, wanted);
  let ok = false;
  try {
    ok = statSync(folder).isDirectory();
  } catch {
    /* missing: reported below */
  }
  if (!ok) throw new Error(`workdir is not a folder: ${folder}`);
  return folder;
}

/** The same tool context with another folder, without freezing the guarded getters a spread would read. */
const inFolder = (ctx: ExtensionToolContext, cwd: string): ExtensionToolContext =>
  Object.create(ctx, { cwd: { value: cwd, enumerable: true, configurable: true } }) as ExtensionToolContext;

/** Whether two paths are the same folder (a shell reports `$PWD`, which may be the symlinked spelling). */
function sameFolder(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return statSync(a).ino === statSync(b).ino && statSync(a).dev === statSync(b).dev;
  } catch {
    return false;
  }
}

/**
 * `cd <folder> && …` where the shell is already in that folder: models write the prefix out of habit
 * and nothing tells them it was a no-op. Detecting it lets the result say so, which is the only
 * signal that reaches the next turn without rewriting what the user sees.
 */
function redundantCd(command: string, at: string, base: string): boolean {
  const found = /^\s*cd\s+(?:--\s+)?('[^']*'|"[^"]*"|[^\s&;|<>]+)\s*&&/.exec(command);
  if (!found) return false;
  const folder = found[1].replace(/^(['"])(.*)\1$/, '$2');
  try {
    return sameFolder(resolve(base, folder), at);
  } catch {
    return false;
  }
}

/**
 * pi's description opens with "in the current working directory", which invites a `cd <folder> && …`
 * prefix on every command — the noise a shell that keeps its folder does not need. Lead with where
 * the shell is instead, and keep pi's own truncation and timeout notes after it.
 */
function shellDescription(definition: ToolDefinition<any, any, any>): string {
  const rest = definition.description.replace(/^Execute a \S+ command in the current working directory\.\s*/, '');
  return `Execute a bash command in the shell's folder. The shell keeps that folder between commands: \`cd\` once instead of prefixing every command, and pass \`workdir\` to run one command elsewhere. ${rest}`;
}

/**
 * pi's `bash` definition plus a `workdir` argument, running through the shell backend the caller
 * supplies. Truncation, renderers and the output schema come from pi's own definition, so the tool
 * keeps behaving like the built-in one.
 */
export function shellToolDefinition(
  definition: ToolDefinition<any, any, any>,
  shells: ShellCommands,
  mode: () => ShellSessionMode,
  sessionCwd: string,
): ToolDefinition {
  return {
    ...definition,
    // bash is on pi's default list; staying off registration keeps a session that dropped it without it.
    defaultActive: false,
    description: shellDescription(definition),
    promptGuidelines: [
      ...(definition.promptGuidelines ?? []),
      'Do not prefix a command with `cd <the session folder> &&`: the shell already starts there, and the prefix only hides what runs.',
      'The shell keeps its folder between commands, so `cd` once into a subfolder instead of repeating it. A result that ends with `[shell folder: …]` means the shell is somewhere other than the session folder — check that line before relying on relative paths.',
      'Pass `workdir` (relative to the session folder, or absolute) to run one command in a subfolder without moving the shell.',
    ],
    parameters: Type.Object({
      command: Type.String({ description: 'Shell command to execute' }),
      timeout: Type.Optional(Type.Number({ description: 'Timeout in seconds (optional, no default timeout)' })),
      workdir: Type.Optional(
        Type.String({
          description: 'Folder to run in: relative to the session folder, or absolute. Defaults to where the shell is.',
        }),
      ),
    }),
    async execute(id, params, signal, onUpdate, ctx) {
      const input = params as { command: string; timeout?: number; workdir?: string };
      const root = ctx.cwd || sessionCwd;
      const folder = workdirOf(root, input.workdir);
      const keeps = mode() === 'session';
      // Where the command starts: the shared shell's folder, or the one a process of its own gets.
      const before = keeps ? (shells.cwd ?? root) : (folder ?? root);
      // The shared shell cannot move for one command, so a subshell takes the `cd` instead;
      // a shell of its own can simply start in the folder.
      const command = folder && keeps ? commandInFolder(input.command, folder) : input.command;
      const result = await definition.execute(
        id,
        { command, timeout: input.timeout },
        signal,
        onUpdate,
        folder && !keeps ? inFolder(ctx, folder) : ctx,
      );

      const notes: string[] = [];
      const failure = shells.takeStartFailure();
      if (failure)
        notes.push(`[The shared shell did not start (${failure}); each command now runs in its own process.]`);
      const at = keeps ? shells.cwd : folder;
      if (at && !sameFolder(at, root)) notes.push(`[shell folder: ${at}]`);
      // Said after the result, not instead of it: the command ran as written, the prefix just did nothing.
      if (keeps && before && redundantCd(input.command, before, root))
        notes.push('[The shell was already in that folder, so the `cd` did nothing — a bare command is enough.]');
      if (!notes.length) return result;
      return {
        ...result,
        content: [...result.content, ...notes.map((text) => ({ type: 'text' as const, text: `\n${text}` }))],
      };
    },
  } as ToolDefinition;
}

export function describeAnswer(a: QuestionAnswer | undefined): string {
  if (!a || (!a.selected.length && !a.other)) return '(no answer)';
  const parts = a.selected.map((s) => `"${s}"`);
  if (a.other) parts.push(`their own answer: "${a.other}"`);
  return parts.join(', ');
}
