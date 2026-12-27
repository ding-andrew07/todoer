import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { extname, join, sep } from 'node:path';
import { acceptedEncoding, compress, worthCompressing } from './http.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

/** Pictures, fonts and sounds are compressed already. */
const COMPRESSIBLE = /^(text\/|application\/(json|manifest\+json|wasm)|image\/svg)/;
const CACHE_LIMIT = 200;
/** Compressed files by ETag and encoding. The tag comes from the content, so an entry is never out of date. */
const compressed = new Map<string, Promise<Buffer>>();

export interface StaticFile {
  body: Buffer;
  type: string;
  cache: string;
}

async function load(root: string, path: string): Promise<StaticFile | null> {
  try {
    const base = await realpath(root);
    // Resolved after following links, so neither ".." nor a link can lead outside the folder.
    const file = await realpath(join(base, path));
    if (!file.startsWith(base.endsWith(sep) ? base : base + sep) || !(await stat(file)).isFile()) return null;
    return {
      body: await readFile(file),
      type: TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      // Vite puts a content hash in the names under assets/, so those never change.
      cache: path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
  } catch {
    return null;
  }
}

/** Finds the file for a URL path. App addresses such as /project/abc get index.html. */
export async function findStatic(root: string, urlPath: string, wantsHtml: boolean): Promise<StaticFile | null> {
  let path: string;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (/[\\:\0]/.test(path) || path.split('/').includes('..')) return null;
  const file = path === '/' ? null : await load(root, path);
  if (file) return file;
  return wantsHtml || extname(path) === '' ? load(root, '/index.html') : null;
}

export async function sendStatic(req: IncomingMessage, res: ServerResponse, file: StaticFile): Promise<void> {
  // Weak, because the compressed and the plain form share it.
  const etag = `W/"${createHash('sha256').update(file.body).digest('base64url').slice(0, 22)}"`;
  const headers: OutgoingHttpHeaders = { 'Cache-Control': file.cache, ETag: etag };
  const canCompress = COMPRESSIBLE.test(file.type) && worthCompressing(file.body);
  if (canCompress) headers.Vary = 'Accept-Encoding';
  if (matches(req.headers['if-none-match'], etag)) {
    res.writeHead(304, headers).end();
    return;
  }
  let body = file.body;
  const encoding = canCompress ? acceptedEncoding(req) : null;
  if (encoding) {
    const key = `${etag} ${encoding}`;
    let result = compressed.get(key);
    if (!result) {
      if (compressed.size >= CACHE_LIMIT) compressed.clear();
      compressed.set(key, (result = compress(body, encoding, true)));
    }
    body = await result;
    headers['Content-Encoding'] = encoding;
  }
  res.writeHead(200, { ...headers, 'Content-Type': file.type, 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function matches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  const plain = (tag: string): string => tag.trim().replace(/^W\//, '');
  return header.trim() === '*' || header.split(',').some((tag) => plain(tag) === plain(etag));
}
