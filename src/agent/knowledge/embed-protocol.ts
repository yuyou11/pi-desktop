import type { DownloadProgress } from './model';

/** Messages exchanged with the embedding child process. */
export type EmbedWorkerRequest =
  | {
      type: 'embed';
      id: number;
      dataDir: string;
      texts: string[];
      kind: 'document' | 'query';
    }
  | { type: 'cancel'; id: number };

export type EmbedWorkerReply =
  | { type: 'progress'; id: number; progress: DownloadProgress }
  | { type: 'result'; id: number; vectors: Float32Array }
  | { type: 'error'; id: number; message: string };
