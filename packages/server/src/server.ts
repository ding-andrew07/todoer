import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AlertSender } from './alert-sender.ts';
import { Auth, clearedCookie } from './auth.ts';
import type { Access } from './auth.ts';
import { backupDaily } from './backup.ts';
import { BODY_LIMIT, HttpError, readJson, requireMethod, sendJson } from './http.ts';
import { handlePush } from './push-api.ts';
import { PushStore } from './push-store.ts';
import { findStatic, sendStatic } from './static.ts';
import { Store } from './store.ts';
import type { SyncResponse } from './store.ts';
import { SyncError, checkRequest } from './validate.ts';
import type { SyncRequest } from './validate.ts';

export interface ServerOptions {
  /** SQLite file, created with its folder when missing. ':memory:' keeps everything in memory, without backups. */
  dbPath: string;
  /** 0 picks a free port. */
  port: number;
  host: string;
  /** Without a token the server only listens on 127.0.0.1. Another one than last time ends all sessions and alert subscriptions. */
  token?: string | undefined;
  /** Folder with the built app. */
  staticDir?: string | undefined;
  /** Other origins the app is opened from, such as https://todo.example.com or a Vite dev server that proxies here. */
  allowedOrigins?: readonly string[] | undefined;
  /**
   * Sends alerts to phones and browsers that subscribed. Off by default, as in the desktop app, which shows
   * its own. Subscriptions and keys are kept beside the database.
   */
  push?: boolean | undefined;
  /**
   * There is exactly one reverse proxy in front, and nothing else can reach this server. Wrong tokens are
   * then counted per address in X-Forwarded-For instead of all together.
   */
  trustProxy?: boolean | undefined;
  /** For tests only: origins on this computer, such as http://127.0.0.1:9000, accepted as push services. */
  pushTestOrigins?: readonly string[] | undefined;
  /** For tests. */
  nowMs?: (() => number) | undefined;
}

export interface TodoerServer {
  url: string;
  port: number;
  close(): Promise<void>;
  /** Same as POST /api/sync, without HTTP. Throws SyncError for input the endpoint would refuse. */
  sync(request: SyncRequest): SyncResponse;
  /** Called with the new cursor after every merge that changed something, wherever it came from. */
  onChange(listener: (cursor: number) => void): () => void;
}

const LOGIN_BODY_LIMIT = 4096;
const MIN_TOKEN_LENGTH = 16;
const HEARTBEAT_MS = 25_000;
const BACKUP_CHECK_MS = 60 * 60_000;
const LOCAL_NAMES = ['127.0.0.1', 'localhost'];

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "font-src 'self'",
    "media-src 'self'", "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'", "base-uri 'none'",
    "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function requireAccess(access: Access): void {
  if (access === 'denied') throw new HttpError(401, 'unauthorized', 'Sign in first');
  if (access === 'limited') throw new HttpError(429, 'too_many_attempts', 'Too many attempts', { 'Retry-After': 60 });
}

function parseOrigins(origins: readonly string[]): URL[] {
  return origins.map((text) => {
    const url = URL.canParse(text) ? new URL(text) : null;
    if (!url || !/^https?:$/.test(url.protocol) || url.origin !== text.replace(/\/$/, '').toLowerCase()) {
      throw new Error(`Not an origin like https://todo.example.com: ${text}`);
    }
    return url;
  });
}

export async function createServer(options: ServerOptions): Promise<TodoerServer> {
  const { dbPath, host, token, staticDir } = options;
  const nowMs = options.nowMs ?? Date.now;
  const origins = parseOrigins(options.allowedOrigins ?? []);
  const elsewhere = origins.some((o) => !LOCAL_NAMES.includes(o.hostname));
  if (!token) {
    if (host !== '127.0.0.1') throw new Error('Without a token the server only listens on 127.0.0.1');
    if (elsewhere) throw new Error('A token is required when the app is opened from another address');
  } else if ((host !== '127.0.0.1' || elsewhere) && token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`The token must have at least ${MIN_TOKEN_LENGTH} characters`);
  }
  const testOrigins = options.pushTestOrigins ?? [];
  if (parseOrigins(testOrigins).some((o) => !LOCAL_NAMES.includes(o.hostname))) {
    throw new Error('pushTestOrigins only takes origins on this computer');
  }
  const auth = token ? new Auth(token, nowMs, options.trustProxy) : null;
  const store = new Store(dbPath, nowMs());
  let push: PushStore | null = null;
  try {
    if (options.push) {
      push = new PushStore(dbPath);
      push.endOthers(token);
    }
  } catch (error) {
    push?.close();
    store.close();
    throw error;
  }
  // Push services want to know whom to contact about a server; the address of the app is enough.
  const contact = origins.find((o) => o.protocol === 'https:')?.origin ?? 'https://localhost';
  const alerts = push && new AlertSender({ store, push, contact, nowMs });
  const listeners = new Set<(cursor: number) => void>();
  const streams = new Set<ServerResponse>();
  const allowedHosts = new Set(origins.map((o) => o.host));
  const allowedOrigins = new Set(origins.map((o) => o.origin));
  let closing: Promise<void> | null = null;

  const backup = (): void => {
    if (dbPath === ':memory:') return;
    try {
      backupDaily(store.db, dbPath, nowMs());
    } catch (error) {
      // A full disk must not stop the app from working.
      console.error('Backup failed:', error);
    }
  };

  function sync(request: SyncRequest): SyncResponse {
    if (closing) throw new Error('The server is closed');
    checkRequest(request, nowMs());
    const { changed, ...response } = store.sync(request);
    if (changed) {
      const cursor = store.cursor();
      alerts?.changed();
      for (const res of streams) res.write(`data: ${JSON.stringify({ cursor })}\n\n`);
      for (const listener of listeners) {
        try {
          listener(cursor);
        } catch (error) {
          console.error('Change listener failed:', error);
        }
      }
    }
    return response;
  }

  function checkSource(req: IncomingMessage, isApi: boolean): void {
    if (!allowedHosts.has((req.headers.host ?? '').toLowerCase())) {
      throw new HttpError(403, 'forbidden_host', 'Unexpected Host');
    }
    const { origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    // Browsers leave Origin out of some requests, such as script tags, but still say where they come from.
    const foreign = origin !== undefined
      ? !allowedOrigins.has(origin)
      : isApi && site !== undefined && site !== 'same-origin' && site !== 'none';
    if (foreign) throw new HttpError(403, 'forbidden_origin', 'Unexpected Origin');
  }

  async function login(req: IncomingMessage, res: ServerResponse): Promise<void> {
    requireMethod(req, 'POST');
    const body = await readJson(req, LOGIN_BODY_LIMIT) as { token?: unknown } | null;
    if (typeof body?.token !== 'string') throw new HttpError(400, 'invalid_request', 'Expected { token }');
    if (!auth) return sendJson(req, res, 200, { ok: true });
    requireAccess(auth.checkToken(body.token, req));
    await sendJson(req, res, 200, { ok: true }, { 'Set-Cookie': auth.sessionCookie(!isLocal(req)) });
  }

  /** Browsers only keep cookies marked Secure from https, which this computer does without. */
  function isLocal(req: IncomingMessage): boolean {
    return LOCAL_NAMES.includes((req.headers.host ?? '').toLowerCase().replace(/:\d+$/, ''));
  }

  function openStream(res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
    });
    // The current cursor first, so a client that reconnects learns what it missed.
    res.write(`data: ${JSON.stringify({ cursor: store.cursor() })}\n\n`);
    streams.add(res);
    res.on('close', () => streams.delete(res));
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?', 1)[0]!;
    const isApi = path === '/api' || path.startsWith('/api/');
    checkSource(req, isApi);

    if (!isApi) {
      requireMethod(req, 'GET', 'HEAD');
      const wantsHtml = (req.headers.accept ?? '').includes('text/html');
      const file = staticDir ? await findStatic(staticDir, path, wantsHtml) : null;
      if (!file) throw new HttpError(404, 'not_found', 'Not found');
      return sendStatic(req, res, file);
    }
    if (path === '/api/health') {
      requireMethod(req, 'GET', 'HEAD');
      return sendJson(req, res, 200, { ok: true });
    }
    if (path === '/api/login') return login(req, res);
    if (path === '/api/logout') {
      requireMethod(req, 'POST');
      return sendJson(req, res, 200, { ok: true }, { 'Set-Cookie': clearedCookie(!isLocal(req)) });
    }

    if (auth) requireAccess(auth.check(req));
    if (path === '/api/sync') {
      requireMethod(req, 'POST');
      return sendJson(req, res, 200, sync(await readJson(req, BODY_LIMIT) as SyncRequest));
    }
    if (path === '/api/events') {
      requireMethod(req, 'GET');
      return openStream(res);
    }
    if (push && alerts && path.startsWith('/api/push/')) return handlePush(req, res, path, { push, alerts, testOrigins, nowMs });
    throw new HttpError(404, 'not_found', 'Not found');
  }

  const http = createHttpServer((req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    // A client that disconnects while we write is normal, and without a listener it would end the process.
    res.on('error', () => {});
    handle(req, res).catch(async (error: unknown) => {
      if (res.headersSent || req.socket.destroyed) return void res.destroy();
      if (error instanceof SyncError) {
        const { status, code, message, index } = error;
        await sendJson(req, res, status, { error: code, message, index });
      } else if (error instanceof HttpError) {
        await sendJson(req, res, error.status, { error: error.code, message: error.message }, error.headers);
      } else {
        console.error('Request failed:', error);
        await sendJson(req, res, 500, { error: 'internal', message: 'Something went wrong' });
      }
    }).catch(() => res.destroy());
  });

  backup();
  try {
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(options.port, host, () => {
        http.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    push?.close();
    store.close();
    throw error;
  }

  const { port } = http.address() as AddressInfo;
  const anyAddress = host === '0.0.0.0' || host === '::';
  const ownName = host.includes(':') ? `[${host}]` : host;
  for (const name of anyAddress ? LOCAL_NAMES : [...LOCAL_NAMES, ownName]) {
    // URL leaves out port 80, as browsers do.
    const url = new URL(`http://${name}:${port}`);
    allowedHosts.add(url.host);
    allowedOrigins.add(url.origin);
  }

  const heartbeat = setInterval(() => {
    for (const res of streams) res.write(':\n\n');
  }, HEARTBEAT_MS);
  const backupTimer = setInterval(backup, BACKUP_CHECK_MS);
  heartbeat.unref();
  backupTimer.unref();
  void alerts?.check();

  async function shutDown(): Promise<void> {
    clearInterval(heartbeat);
    clearInterval(backupTimer);
    const closed = new Promise<void>((resolve) => http.close(() => resolve()));
    for (const res of streams) res.destroy();
    const impatient = setTimeout(() => http.closeAllConnections(), 1000);
    await Promise.all([closed, alerts?.stop()]);
    clearTimeout(impatient);
    listeners.clear();
    push?.close();
    store.close();
  }

  return {
    url: `http://${anyAddress ? '127.0.0.1' : ownName}:${port}`,
    port,
    close: () => (closing ??= shutDown()),
    sync,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
