// Before/after file snapshots for write/edit tool calls, so a session can rewind
// its transcript and undo the file changes along with it.
import fs from 'node:fs';
import type { FileContent, NestedFileOutput, SessionMeta } from '@shared/protocol';

export const UNDO_SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;

export type FileSnapshot = { exists: boolean; data: string | null; recoverable: boolean };
export type UndoRecord = { toolCallId: string; path: string; before: FileSnapshot; after: FileSnapshot };

export function snapshotFile(file: string): FileSnapshot {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { exists: false, data: null, recoverable: true };
    if (stat.size > UNDO_SNAPSHOT_MAX_BYTES) return { exists: true, data: null, recoverable: false };
    return { exists: true, data: fs.readFileSync(file).toString('base64'), recoverable: true };
  } catch (err: any) {
    return err?.code === 'ENOENT'
      ? { exists: false, data: null, recoverable: true }
      : { exists: true, data: null, recoverable: false };
  }
}

export function snapshotContent({ before, after }: UndoRecord): FileContent {
  const old = before.data === null ? null : Buffer.from(before.data, 'base64');
  const next = after.data === null ? null : Buffer.from(after.data, 'base64');
  const binary = !before.recoverable || !after.recoverable || !!old?.includes(0) || !!next?.includes(0);
  return {
    before: binary ? null : (old?.toString('utf8') ?? null),
    after: binary ? null : (next?.toString('utf8') ?? null),
    binary,
  };
}

export function fileOutput(record: UndoRecord, meta: SessionMeta): NestedFileOutput {
  return {
    toolCallId: record.toolCallId,
    path: record.path,
    kind: record.before.exists ? 'edit' : 'write',
    ...(!meta.baseCommit && { content: snapshotContent(record) }),
  };
}

export function sameSnapshot(actual: FileSnapshot, expected: FileSnapshot) {
  return (
    actual.recoverable && expected.recoverable && actual.exists === expected.exists && actual.data === expected.data
  );
}

export function restoreSnapshot(file: string, snapshot: FileSnapshot) {
  if (!snapshot.recoverable) throw new Error(`The file is too large to undo safely: ${file}`);
  if (!snapshot.exists) {
    try {
      fs.unlinkSync(file);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }
    return;
  }
  if (snapshot.data === null) throw new Error(`The previous contents could not be saved: ${file}`);
  fs.writeFileSync(file, Buffer.from(snapshot.data, 'base64'));
}
