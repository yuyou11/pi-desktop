import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { MINUTES_AUDIO_SCHEME, MINUTES_RECORDING_ID } from '@shared/minutes';

/** Serves saved minutes WAV files to the main window's `<audio>` player, with Range seeking. */
export async function serveMinutesAudio(request: Request, dataDir: string): Promise<Response> {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const url = new URL(request.url);
    if (
      url.protocol !== `${MINUTES_AUDIO_SCHEME}:` ||
      !MINUTES_RECORDING_ID.test(url.hostname) ||
      url.pathname !== '/audio.wav'
    )
      return new Response(null, { status: 404 });
    const file = path.join(dataDir, 'minutes', url.hostname, 'audio.wav');
    const info = await stat(file);
    if (!info.isFile()) return new Response(null, { status: 404 });
    const headers = new Headers({
      'content-type': 'audio/wav',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    });
    const range = request.headers.get('range');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match) return new Response(null, { status: 416, headers });
      let start = match[1] ? Number(match[1]) : NaN;
      let end = match[2] ? Number(match[2]) : NaN;
      if (Number.isNaN(start) && Number.isNaN(end)) return new Response(null, { status: 416, headers });
      if (Number.isNaN(start)) {
        start = Math.max(0, info.size - end);
        end = info.size - 1;
      } else if (Number.isNaN(end)) {
        end = info.size - 1;
      }
      if (start > end || start >= info.size)
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${info.size}` } });
      end = Math.min(end, info.size - 1);
      headers.set('content-range', `bytes ${start}-${end}/${info.size}`);
      headers.set('content-length', String(end - start + 1));
      if (request.method === 'HEAD') return new Response(null, { status: 206, headers });
      const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
      return new Response(stream, { status: 206, headers });
    }
    headers.set('content-length', String(info.size));
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
    const stream = Readable.toWeb(createReadStream(file)) as ReadableStream;
    return new Response(stream, { status: 200, headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}
