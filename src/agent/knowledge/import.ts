import { randomUUID } from 'node:crypto';
import { cp, mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import type { KnowledgeImport, KnowledgeSource, KnowledgeSourceKind } from '@shared/knowledge';
import { collectSourceFiles } from './chunking';

/**
 * Importing a file or folder into a base's own `raw/` folder.
 *
 * The user picks an external path; the files are copied, never moved, so the
 * original stays where it is and the base can be deleted without touching it.
 * The copy happens through a temporary name, so a failed import never leaves a
 * half-written source behind.
 */

export interface ImportPlan {
  kind: KnowledgeSourceKind;
  /** Suggested name inside `raw/`. */
  name: string;
  origin: string;
  /** Source file -> path relative to the source root. */
  files: { from: string; rel: string }[];
  truncated: boolean;
}

export interface ImportProgress {
  done: number;
  total: number;
  file: string;
}

export async function planImport(input: KnowledgeImport): Promise<ImportPlan> {
  const origin = input.path;
  const info = await stat(origin).catch(() => null);
  if (!info) throw new Error(`Not found: ${origin}`);
  if (!info.isDirectory() && !info.isFile()) throw new Error(`Not a file or folder: ${origin}`);

  const kind: KnowledgeSourceKind = info.isDirectory() ? 'folder' : 'file';
  const collected = await collectSourceFiles([{ path: origin, kind, addedAt: 0 }]);
  if (kind === 'file' && collected.files.length === 0) {
    throw new Error(`Unsupported file type: ${basename(origin)}`);
  }

  const files = collected.files.map((from) => ({
    from,
    rel: kind === 'folder' ? relative(origin, from).split(sep).join('/') : basename(from),
  }));
  return {
    kind,
    name: basename(origin) || 'import',
    origin,
    files,
    truncated: collected.truncated,
  };
}

/** `name`, `name (2)`, … so two imports never overwrite each other. */
export async function uniqueName(rawDir: string, name: string): Promise<string> {
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; n < 10_000; n += 1) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
    const taken = await stat(join(rawDir, candidate)).then(
      () => true,
      () => false,
    );
    if (!taken) return candidate;
  }
  throw new Error(`Cannot find a free name for ${name}`);
}

export async function importInto(
  rawDir: string,
  plan: ImportPlan,
  name: string,
  onProgress?: (progress: ImportProgress) => void,
  /** Re-importing the same origin replaces its previous copy. */
  replace = false,
): Promise<KnowledgeSource> {
  await mkdir(rawDir, { recursive: true });
  const token = randomUUID().slice(0, 8);
  const dest = join(rawDir, name);

  if (plan.kind === 'file') {
    const tmp = join(rawDir, `.import-${token}`);
    try {
      await cp(plan.files[0].from, tmp, { preserveTimestamps: true });
      if (replace) await rm(dest, { force: true });
      await rename(tmp, dest);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    onProgress?.({ done: 1, total: 1, file: name });
    return { path: name, origin: plan.origin, kind: 'file', addedAt: Date.now() };
  }

  const tmpDir = join(rawDir, `.import-${token}`);
  await mkdir(tmpDir, { recursive: true });
  try {
    let done = 0;
    for (const file of plan.files) {
      const target = join(tmpDir, ...file.rel.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await cp(file.from, target, { preserveTimestamps: true });
      done += 1;
      onProgress?.({ done, total: plan.files.length, file: file.rel });
    }
    if (replace) await rm(dest, { recursive: true, force: true });
    await rename(tmpDir, dest);
  } catch (err) {
    await rm(tmpDir, { recursive: true, force: true });
    throw err;
  }
  return { path: name, origin: plan.origin, kind: 'folder', addedAt: Date.now() };
}
