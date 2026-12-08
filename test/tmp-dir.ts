// Removing a test's temporary folder on Windows: a hub that just shut down can still hold a handle on its
// worktree or git files, so the recursive delete fails with ENOTEMPTY/EPERM for a moment. Retry briefly and
// never let a leftover folder turn a test's own result into a failure.
import fs from 'node:fs';

const RETRY_LIMIT = 20;
const RETRY_DELAY_MS = 100;
const TRANSIENT = new Set(['ENOTEMPTY', 'EPERM', 'EBUSY', 'EACCES']);

export function removeTemporary(dir: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: RETRY_DELAY_MS });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') return;
      if (!TRANSIENT.has(code) || attempt >= RETRY_LIMIT) return;
      // A blocking wait keeps a synchronous teardown synchronous; the folder is gone within a few tries.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_DELAY_MS);
    }
  }
}
