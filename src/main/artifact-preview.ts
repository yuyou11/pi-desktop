import fs from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACT_LIMITS, artifactPreviewId } from '@shared/artifacts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  'sandbox allow-scripts allow-same-origin',
].join('; ');

async function regularFile(root: string, pathname: string) {
  const parts = decodeURIComponent(pathname.slice(1)).split('/');
  if (parts.some((part) => !part || /[. ]$|[\\:\0]/.test(part))) return null;
  if (!root || (await fs.lstat(root)).isSymbolicLink() || (await fs.lstat(path.dirname(root))).isSymbolicLink())
    return null;
  let file = root;
  for (const part of parts) {
    file = path.join(file, part);
    if ((await fs.lstat(file)).isSymbolicLink()) return null;
  }
  const info = await fs.stat(file);
  return info.isFile() && info.size <= ARTIFACT_LIMITS.fileBytes ? file : null;
}

/** One guest partition serves a single saved artifact, never arbitrary paths or other artifact origins. */
export async function serveArtifactPreview(request: Request, id: string, root: Promise<string>): Promise<Response> {
  const headers = { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
  const missing = () => new Response(null, { status: 404, headers });
  try {
    if (artifactPreviewId(request.url) !== id || request.method !== 'GET') return missing();
    const url = new URL(request.url);
    const file = await regularFile(await root, url.pathname);
    if (!file) return missing();
    const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    return new Response(new Uint8Array(await fs.readFile(file)), { headers: { ...headers, 'content-type': type } });
  } catch {
    return missing();
  }
}
