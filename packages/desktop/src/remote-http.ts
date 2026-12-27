import type { SyncRequest, SyncResponse } from '@todoer/server';
import { errorCode } from './atomic.ts';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const REQUEST_MS = 120_000;
/** The server sends a sign of life every 25 seconds. */
const SILENCE_MS = 70_000;

/** `password`: refused. `busy`: come back later. `too-large`, `patch`, `clock`: about what was sent. */
export type RemoteProblem = 'offline' | 'password' | 'busy' | 'too-large' | 'patch' | 'clock' | 'other';

/** The message is shown to the user, so it never quotes what was sent. */
export class RemoteError extends Error {
  readonly problem: RemoteProblem;
  /** Position of the patch that was refused. */
  readonly index: number | undefined;
  readonly retryAfterMs: number;
  /** The server's own time, when it said so. */
  readonly serverMs: number | undefined;

  constructor(problem: RemoteProblem, message: string, more: { index?: number | undefined; retryAfterMs?: number; serverMs?: number | undefined } = {}) {
    super(message);
    this.name = 'RemoteError';
    this.problem = problem;
    this.index = more.index;
    this.retryAfterMs = more.retryAfterMs ?? 0;
    this.serverMs = more.serverMs;
  }
}

/** The origin to talk to. Throws in plain words when the password could be read on the way there. */
export function parseAddress(text: string, ownPort?: number): string {
  const typed = text.trim();
  const local = LOCAL_HOSTS.includes(typed.toLowerCase().replace(/(:\d+)?(\/.*)?$/, ''));
  const full = typed.includes('://') ? typed : `${local ? 'http' : 'https'}://${typed}`;
  if (typed === '' || !URL.canParse(full)) throw new Error('Enter an address like https://todo.example.com');
  const url = new URL(full);
  if (url.username || url.password) throw new Error('Leave the name and password out of the address');
  const isLocal = LOCAL_HOSTS.includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) throw new Error('The address must start with https://');
  if (isLocal && url.port === String(ownPort)) throw new Error('This is the address of the app on this computer');
  return url.origin;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** A Todoer server behind HTTP. The password goes to `address` and nowhere else. */
export class RemoteServer {
  private readonly address: string;
  private readonly password: string;
  private readonly fetch: Fetch;
  private cookie: string | null = null;

  constructor(address: string, password: string, fetchIt: Fetch = fetch) {
    this.address = address;
    this.password = password;
    this.fetch = fetchIt;
  }

  async sync(request: SyncRequest, signal?: AbortSignal): Promise<SyncResponse> {
    return this.call('/api/sync', post(request), REQUEST_MS, signal, async (response) => {
      const reply = await json(response) as SyncResponse | null;
      const valid = Number.isSafeInteger(reply?.cursor) && Array.isArray(reply?.patches)
        && reply.patches.every((p) => typeof p === 'object' && p !== null && typeof p.fields === 'object' && p.fields !== null);
      // Asking for more after such a reply would never end.
      const stuck = reply?.more && (reply.patches.length === 0 || reply.cursor === request.cursor);
      if (!valid || stuck) throw notTodoer();
      return reply;
    });
  }

  /** Calls back with the server's cursor, at once and after each change there. Ends when the connection does. */
  async listen(onCursor: (cursor: number) => void, signal: AbortSignal): Promise<void> {
    await this.call('/api/events', { headers: { Accept: 'text/event-stream' } }, SILENCE_MS, signal, async (response, alive) => {
      const decoder = new TextDecoder();
      let rest = '';
      for await (const chunk of response.body ?? []) {
        alive();
        const lines = (rest + decoder.decode(chunk as Uint8Array, { stream: true })).split('\n');
        rest = lines.pop()!;
        if (rest.length > 10_000) throw notTodoer();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const { cursor } = (parse(line.slice(5)) ?? {}) as { cursor?: unknown };
          if (Number.isSafeInteger(cursor)) onCursor(cursor as number);
        }
      }
    });
  }

  private async call<T>(
    path: string, init: RequestInit, timeoutMs: number, signal: AbortSignal | undefined,
    read: (response: Response, alive: () => void) => Promise<T>,
  ): Promise<T> {
    const credentials = await this.credentials(signal);
    return this.request(path, { ...init, headers: { ...init.headers as Record<string, string>, ...credentials } }, timeoutMs, signal, read);
  }

  private async request<T>(
    path: string, init: RequestInit, timeoutMs: number, signal: AbortSignal | undefined,
    read: (response: Response, alive: () => void) => Promise<T>,
  ): Promise<T> {
    const control = new AbortController();
    const abort = (): void => control.abort();
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort);
    let timer = setTimeout(abort, timeoutMs);
    const alive = (): void => {
      clearTimeout(timer);
      timer = setTimeout(abort, timeoutMs);
    };
    try {
      // Followed by hand, that is never: a redirect would take the password and the tasks elsewhere.
      const response = await this.fetch(`${this.address}${path}`, { ...init, redirect: 'manual', signal: control.signal });
      if (!response.ok) throw await failure(response);
      return await read(response, alive);
    } catch (error) {
      if (error instanceof RemoteError) {
        if (error.problem === 'password') this.cookie = null;
        throw error;
      }
      throw new RemoteError('offline', connectionMessage(error));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      // Lets go of a body that was not read to its end.
      control.abort();
    }
  }

  private async credentials(signal: AbortSignal | undefined): Promise<Record<string, string>> {
    if (/^[\x21-\x7e]+$/.test(this.password)) return { Authorization: `Bearer ${this.password}` };
    // Spaces and other letters do not fit in that header, so sign in as a browser does.
    this.cookie ??= await this.request('/api/login', post({ token: this.password }), REQUEST_MS, signal, async (response) => {
      const [cookie] = response.headers.getSetCookie();
      if (!cookie) throw notTodoer();
      return cookie.split(';', 1)[0]!;
    });
    return { Cookie: this.cookie };
  }
}

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const notTodoer = (): RemoteError => new RemoteError('other', 'Something answers at this address, but it is not a Todoer server.');

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function json(response: Response): Promise<unknown> {
  const value = parse(await response.text());
  if (typeof value !== 'object' || value === null) throw notTodoer();
  return value;
}

async function failure(response: Response): Promise<RemoteError> {
  const { status, headers } = response;
  if (status >= 300 && status < 400) return new RemoteError('other', 'The server sends us on to another address. For safety this is not followed; enter the final address instead.');
  const { error, index: at } = (parse(await response.text()) ?? {}) as { error?: unknown; index?: unknown };
  const index = Number.isSafeInteger(at) ? at as number : undefined;
  switch (status) {
    case 401: return new RemoteError('password', 'The server does not accept the password.');
    case 403: return new RemoteError('other', 'The server is not set up to be reached at this address.');
    case 404: return notTodoer();
    case 413: return new RemoteError('too-large', 'It is too large for the server.');
    case 429: return new RemoteError('busy', 'Too many attempts with a wrong password. Trying again in a while.', { retryAfterMs: 1000 * (Number(headers.get('retry-after')) || 0) });
    case 400:
      if (error === 'clock_skew') {
        return new RemoteError('clock', 'The clocks of this computer and the server differ.', { index, serverMs: Date.parse(headers.get('date') ?? '') || undefined });
      }
      if (error === 'invalid_patch') return new RemoteError('patch', 'The server does not accept this value. It may be an older version.', { index });
      return new RemoteError('other', 'The server does not understand this app. One of them may need an update.');
    // What a proxy says when the server behind it is down.
    case 502: case 503: case 504: return new RemoteError('offline', 'The server is not running right now.');
    default: return new RemoteError('other', `The server has a problem (error ${status}).`);
  }
}

function connectionMessage(error: unknown): string {
  const code = errorCode((error as Error | null)?.cause) || errorCode(error);
  if (/CERT|SSL|TLS|SIGNATURE/.test(code)) return 'The connection is not safe: the certificate of this address is not valid.';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'The address was not found. Check it, and the internet connection.';
  return 'The server does not answer. Check the internet connection.';
}
