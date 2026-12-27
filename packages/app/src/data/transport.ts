import type { Patch } from '@todoer/core';

export interface SyncRequest {
  deviceId: string;
  cursor: number;
  patches: Patch[];
}

export interface SyncReply {
  cursor: number;
  patches: Patch[];
  more: boolean;
  /** Id of the server's database. It changes when a backup is put back. Older servers do not send it. */
  db?: string;
}

export type SyncProblem = 'offline' | 'signed-out' | 'clock-skew' | 'refused';

export class SyncError extends Error {
  readonly problem: SyncProblem;
  /** Position of the one patch the server cannot accept, when that is the reason. */
  readonly badPatch: number | undefined;

  constructor(problem: SyncProblem, message: string, badPatch?: number) {
    super(message);
    this.problem = problem;
    this.badPatch = badPatch;
  }
}

export interface Transport {
  /** Whether a server answers at all; quick to give up. */
  reachable(): Promise<boolean>;
  sync(request: SyncRequest): Promise<SyncReply>;
  /** Exchanges the server's token for a session cookie. */
  signIn(token: string): Promise<'ok' | 'wrong' | 'wait' | 'offline'>;
  /** Ends the session of this browser. */
  signOut(): Promise<'ok' | 'offline' | 'refused'>;
  /** Calls back with the server's cursor after each change there, and with null whenever the stream (re)opens. */
  listen(onSignal: (cursor: number | null) => void): () => void;
}

export function httpTransport(base = ''): Transport {
  return {
    async reachable() {
      try {
        return (await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(4000) })).ok;
      } catch {
        return false;
      }
    },

    async sync(request) {
      let response: Response;
      try {
        response = await fetch(`${base}/api/sync`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        throw new SyncError('offline', String(error));
      }
      const text = await response.text().catch(() => '');
      if (!response.ok) throw failure(response.status, text, request.patches.length);
      try {
        const reply = JSON.parse(text) as SyncReply;
        if (Array.isArray(reply.patches) && Number.isFinite(reply.cursor)) return reply;
      } catch { /* falls through to the error below */ }
      throw new SyncError('refused', 'The reply was not a sync reply');
    },

    async signIn(token) {
      try {
        const { ok, status } = await fetch(`${base}/api/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
        });
        return ok ? 'ok' : status === 429 ? 'wait' : status >= 500 ? 'offline' : 'wrong';
      } catch {
        return 'offline';
      }
    },

    async signOut() {
      try {
        const { ok, status } = await fetch(`${base}/api/logout`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15_000),
        });
        // 401: the session was over already.
        return ok || status === 401 ? 'ok' : status >= 502 && status <= 504 ? 'offline' : 'refused';
      } catch {
        return 'offline';
      }
    },

    listen(onSignal) {
      let source: EventSource | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let wait = 5000;
      const connect = (): void => {
        source = new EventSource(`${base}/api/events`);
        source.onopen = () => {
          wait = 5000;
          onSignal(null);
        };
        source.onmessage = (event: MessageEvent<string>) => {
          try {
            onSignal(Number((JSON.parse(event.data) as { cursor: number }).cursor));
          } catch {
            onSignal(null);
          }
        };
        source.onerror = () => {
          // After an HTTP error the browser gives up for good, so we try again ourselves.
          if (source?.readyState !== EventSource.CLOSED) return;
          timer = setTimeout(connect, wait);
          wait = Math.min(wait * 2, 60_000);
        };
      };
      connect();
      return () => {
        clearTimeout(timer);
        source?.close();
      };
    },
  };
}

function failure(status: number, text: string, patches: number): SyncError {
  let body: { error?: unknown; index?: unknown } = {};
  try {
    body = (JSON.parse(text) ?? {}) as typeof body;
  } catch { /* not from our server */ }
  const message = `${status} ${text.slice(0, 200)}`;
  if (status === 401) return new SyncError('signed-out', message);
  if (body.error === 'clock_skew') return new SyncError('clock-skew', message);
  if (body.error === 'invalid_patch' && typeof body.index === 'number') return new SyncError('refused', message, body.index);
  // One change too large to be sent at all would otherwise hold up the rest for ever.
  if (status === 413 && patches === 1) return new SyncError('refused', message, 0);
  // A proxy in front of a stopped server answers 502 to 504.
  return new SyncError(status >= 502 && status <= 504 ? 'offline' : 'refused', message);
}
