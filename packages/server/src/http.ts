/** The pieces every endpoint uses: refusals, reading a body, and sending an answer. */
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

export const BODY_LIMIT = 1024 * 1024;
/** Below this, compressing saves nothing worth the work. */
const COMPRESS_FROM = 1024;

/** A refusal with a fixed status. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: OutgoingHttpHeaders;

  constructor(status: number, code: string, message: string, headers: OutgoingHttpHeaders = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function requireMethod(req: IncomingMessage, ...allowed: string[]): void {
  if (!allowed.includes(req.method ?? '')) {
    throw new HttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: allowed.join(', ') });
  }
}

export async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  // A page of another origin cannot send this type without asking first, which we never allow.
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'unsupported_media_type', 'Expected application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
    // A little too much is read to the end, so the client gets the answer; far too much is cut off.
    else if (size > limit + 8 * BODY_LIMIT) break;
  }
  if (size > limit) throw new HttpError(413, 'too_large', `Body is over ${limit} bytes`, { Connection: 'close' });
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'Body is not valid JSON');
  }
}

export type Encoding = 'br' | 'gzip';

/** The best encoding the client accepts, or null for none. */
export function acceptedEncoding(req: IncomingMessage): Encoding | null {
  const offers = new Map<string, number>();
  for (const part of String(req.headers['accept-encoding'] ?? '').toLowerCase().split(',')) {
    const [name = '', ...params] = part.split(';').map((p) => p.trim());
    const q = params.find((p) => p.startsWith('q='));
    offers.set(name, q ? Number(q.slice(2)) : 1);
  }
  const accepts = (name: Encoding): boolean => (offers.get(name) ?? offers.get('*') ?? 0) > 0;
  return accepts('br') ? 'br' : accepts('gzip') ? 'gzip' : null;
}

const brotli = promisify(brotliCompress);
const zip = promisify(gzip);

/** `thorough` for files that are compressed once and sent many times. */
export function compress(body: Buffer, encoding: Encoding, thorough: boolean): Promise<Buffer> {
  if (encoding === 'gzip') return zip(body, { level: thorough ? 9 : 5 });
  return brotli(body, {
    params: { [constants.BROTLI_PARAM_QUALITY]: thorough ? 10 : 4, [constants.BROTLI_PARAM_SIZE_HINT]: body.length },
  });
}

export const worthCompressing = (body: Buffer): boolean => body.length >= COMPRESS_FROM;

export async function sendJson(
  req: IncomingMessage, res: ServerResponse, status: number, value: unknown, headers: OutgoingHttpHeaders = {},
): Promise<void> {
  let body = Buffer.from(JSON.stringify(value));
  const all: OutgoingHttpHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers };
  const encoding = worthCompressing(body) ? acceptedEncoding(req) : null;
  if (encoding) {
    body = await compress(body, encoding, false) as typeof body;
    all['Content-Encoding'] = encoding;
    all.Vary = 'Accept-Encoding';
  }
  res.writeHead(status, { ...all, 'Content-Length': body.length });
  res.end(body);
}
