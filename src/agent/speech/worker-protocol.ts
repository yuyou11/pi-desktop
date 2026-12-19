/** Messages exchanged with the speech-recognition child process. */
export type SpeechWorkerRequest =
  | { type: 'start'; id: string; modelDir: string; sampleRate: number }
  | { type: 'audio'; id: string; samples: Float32Array }
  | { type: 'finish'; id: string };

export type SpeechWorkerReply =
  | { type: 'ready'; id: string }
  | { type: 'result'; id: string; text: string; final?: boolean }
  | { type: 'error'; id: string; message: string };
