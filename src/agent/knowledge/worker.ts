/**
 * Embedding child process.
 *
 * onnxruntime aborts with SIGILL when it runs inside the Electron
 * utilityProcess on some machines (an aligned allocation the process cannot
 * satisfy). The host therefore forks this entry with ELECTRON_RUN_AS_NODE=1,
 * which gives onnxruntime a plain Node address space while still using the
 * Electron binary that ships with the app. It owns the model and answers one
 * request at a time; the host schedules batches and sends `cancel` when a
 * request is no longer wanted.
 */
import { embedDocuments, embedQuery } from './embed-core';
import type { EmbedWorkerReply, EmbedWorkerRequest } from './embed-protocol';
import type { DownloadProgress } from './model';

const send = (message: EmbedWorkerReply) => {
  process.send?.(message);
};

async function run(
  message: Extract<EmbedWorkerRequest, { type: 'embed' }>,
  controller: AbortController,
): Promise<void> {
  const { id, dataDir, texts, kind } = message;
  const options = {
    onProgress: (progress: DownloadProgress) => send({ type: 'progress', id, progress }),
    signal: controller.signal,
  };
  try {
    const vectors =
      kind === 'query'
        ? await embedQuery(dataDir, texts[0] ?? '', options)
        : await embedDocuments(dataDir, texts, options);
    send({ type: 'result', id, vectors });
  } catch (err) {
    send({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
  }
}

// One request at a time: an aborted request still finishes its forward pass,
// and the next batch must wait for it rather than compete for the model.
let chain: Promise<void> = Promise.resolve();
const active = new Map<number, AbortController>();
const cancelled = new Set<number>();
process.on('message', (message: EmbedWorkerRequest) => {
  if (message?.type === 'cancel') {
    const controller = active.get(message.id);
    if (controller) controller.abort();
    else cancelled.add(message.id);
    return;
  }
  if (message?.type !== 'embed') return;
  chain = chain.then(async () => {
    if (cancelled.delete(message.id)) {
      send({ type: 'error', id: message.id, message: 'aborted' });
      return;
    }
    const controller = new AbortController();
    active.set(message.id, controller);
    try {
      await run(message, controller);
    } finally {
      active.delete(message.id);
    }
  });
});

// The host went away with this child still attached: do not linger as an orphan.
process.on('disconnect', () => process.exit(0));

// A rejected promise nobody awaited would otherwise take the child down silently.
process.on('unhandledRejection', (err) => {
  process.stderr.write(`knowledge embed worker: ${err instanceof Error ? err.stack : String(err)}\n`);
});
