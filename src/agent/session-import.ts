// Importing sessions that already exist: pi CLI session files and DeepSeek /
// Cherry Studio chat exports, converted into normal desktop sessions.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appChatsDir } from './app-paths';
import { importCherryChats as convertCherryChats, scanCherryExport } from './cherry';
import { importDeepSeekChats as convertDeepSeekChats, scanDeepSeekExport } from './deepseek';
import * as git from './git';
import { readSessionHeader } from './session-transcript';
import type { CherryExportSummary, CherryImportRequest } from '@shared/cherry';
import type { DeepSeekExportSummary, DeepSeekImportRequest } from '@shared/deepseek';
import type { HostEvent, ImportableSession, SessionMeta } from '@shared/protocol';

export interface ImportHost {
  metas: SessionMeta[];
  agentDir: string;
  dataDir: string;
  cliSessionsDir?: string;
  titleState(
    title: string | undefined,
    autoName: boolean | undefined,
    fallback: string,
  ): Pick<SessionMeta, 'title' | 'autoName' | 'titleLocked' | 'autoNamed' | 'nameAttempted'>;
  save(): void;
  emit(event: HostEvent): void;
  emitMeta(meta: SessionMeta): void;
}

/** Sessions the pi CLI created for this project that the desktop does not know yet. */
export function importableSessions(host: ImportHost, projectPath: string): ImportableSession[] {
  const known = new Set(host.metas.map((m) => m.sessionFile).filter(Boolean));
  const out: ImportableSession[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(p, depth + 1);
      else if (e.name.endsWith('.jsonl') && !known.has(p)) {
        const info = readSessionHeader(p);
        if (info && path.resolve(info.cwd) === path.resolve(projectPath)) out.push({ file: p, ...info });
      }
    }
  };
  walk(host.cliSessionsDir ?? path.join(host.agentDir, 'sessions'), 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

export async function importPiSession(host: ImportHost, file: string): Promise<SessionMeta> {
  const info = readSessionHeader(file);
  if (!info) throw new Error('Not a pi session file');
  const root = await git.repoRoot(info.cwd);
  const branch = root ? await git.currentBranch(root) : null;
  let baseBranch = branch;
  let baseCommit = root ? await git.head(root) : null;
  // On a feature branch the earlier work is what the diff should show: measure from where it left the default branch.
  const trunk = root && branch && branch !== 'HEAD' ? await git.defaultBranch(root) : null;
  const fork = trunk && trunk !== branch ? await git.mergeBase(root!, trunk) : null;
  if (trunk && fork) {
    baseBranch = trunk;
    baseCommit = fork;
  }
  const meta: SessionMeta = {
    id: crypto.randomUUID(),
    kind: 'code',
    ...host.titleState(info.name || info.firstPrompt?.slice(0, 60) || 'Imported session', false, 'Imported session'),
    projectPath: info.cwd,
    cwd: info.cwd,
    branch,
    baseBranch,
    baseCommit,
    worktree: false,
    mode: 'auto',
    outputStyle: 'default',
    sessionFile: file,
    createdAt: info.mtime,
    updatedAt: info.mtime,
    pr: null,
    imported: true,
  };
  host.metas.unshift(meta);
  host.save();
  return meta;
}

/** What a DeepSeek export holds, with the conversations already in the sidebar marked. */
export function scanChatExport(host: ImportHost, zip: string): DeepSeekExportSummary {
  const known = new Set(host.metas.map((m) => m.deepSeekId).filter(Boolean) as string[]);
  return scanDeepSeekExport(zip, known);
}

/** Import the chosen DeepSeek conversations as Chat sessions. */
export async function importChats(host: ImportHost, request: DeepSeekImportRequest): Promise<SessionMeta[]> {
  const rootDir = appChatsDir(host.dataDir);
  fs.mkdirSync(rootDir, { recursive: true });
  const known = new Set(host.metas.map((m) => m.deepSeekId).filter(Boolean) as string[]);
  const chats = await convertDeepSeekChats({
    zip: request.zip,
    ids: request.ids,
    rootDir,
    onProgress: (done, total) => host.emit({ type: 'chat_import', done, total }),
  });
  const added: SessionMeta[] = [];
  for (const chat of chats) {
    // The converter writes before the host can skip: take back the folder a duplicate left behind.
    if (known.has(chat.sourceId)) {
      fs.rmSync(chat.cwd, { recursive: true, force: true });
      continue;
    }
    const meta: SessionMeta = {
      id: crypto.randomUUID(),
      kind: 'chat',
      // The conversation's own title belongs to the user's history: never rename it automatically.
      title: chat.title,
      autoName: false,
      titleLocked: true,
      autoNamed: false,
      nameAttempted: true,
      projectPath: chat.cwd,
      cwd: chat.cwd,
      branch: null,
      baseBranch: null,
      baseCommit: null,
      worktree: false,
      mode: 'auto',
      outputStyle: 'default',
      sessionFile: chat.sessionFile,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      pr: null,
      deepSeekId: chat.sourceId,
      ...(chat.pinned ? { pinned: true } : {}),
    };
    added.push(meta);
  }
  if (!added.length) return [];
  host.metas.push(...added);
  host.metas.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  host.save();
  for (const meta of added) host.emitMeta(meta);
  return added;
}

/** What a Cherry Studio backup holds, with the conversations already in the sidebar marked. */
export function scanCherryChatExport(host: ImportHost, backupPath: string): CherryExportSummary {
  const known = new Set(host.metas.map((m) => m.cherryStudioId).filter(Boolean) as string[]);
  return scanCherryExport(backupPath, known);
}

/** Import the chosen Cherry Studio conversations as Chat sessions. */
export async function importCherryChatsFromBackup(
  host: ImportHost,
  request: CherryImportRequest,
): Promise<SessionMeta[]> {
  const rootDir = appChatsDir(host.dataDir);
  fs.mkdirSync(rootDir, { recursive: true });
  const known = new Set(host.metas.map((m) => m.cherryStudioId).filter(Boolean) as string[]);
  const chats = await convertCherryChats({
    path: request.path,
    ids: request.ids,
    rootDir,
    onProgress: (done, total) => host.emit({ type: 'chat_import', done, total }),
  });
  const added: SessionMeta[] = [];
  for (const chat of chats) {
    // The converter writes before the host can skip: take back the folder a duplicate left behind.
    if (known.has(chat.sourceId)) {
      fs.rmSync(chat.cwd, { recursive: true, force: true });
      continue;
    }
    const meta: SessionMeta = {
      id: crypto.randomUUID(),
      kind: 'chat',
      // The conversation's own title belongs to the user's history: never rename it automatically.
      title: chat.title,
      autoName: false,
      titleLocked: true,
      autoNamed: false,
      nameAttempted: true,
      projectPath: chat.cwd,
      cwd: chat.cwd,
      branch: null,
      baseBranch: null,
      baseCommit: null,
      worktree: false,
      mode: 'auto',
      outputStyle: 'default',
      sessionFile: chat.sessionFile,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      pr: null,
      cherryStudioId: chat.sourceId,
      ...(chat.pinned ? { pinned: true } : {}),
    };
    added.push(meta);
  }
  if (!added.length) return [];
  host.metas.push(...added);
  host.metas.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  host.save();
  for (const meta of added) host.emitMeta(meta);
  return added;
}
