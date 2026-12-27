import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

const COOKIE = 'todoer_session';
/** Browsers cap cookies at 400 days. */
const SESSION_SECONDS = 400 * 24 * 3600;
const MAX_FAILURES = 10;
const WINDOW_MS = 60_000;

/** Makes the browser forget the session. */
export const clearedCookie = (secure: boolean): string =>
  `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;

export type Access = 'ok' | 'denied' | 'limited';

function sameText(a: string, b: string): boolean {
  const hash = (s: string): Buffer => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}

/** All of them: a neighbouring domain can set one of the same name, which must not sign anyone out. */
function sessionValues(header: string | undefined): string[] {
  return (header ?? '').split(';').flatMap((part) => {
    const at = part.indexOf('=');
    return part.slice(0, at).trim() === COOKIE ? [part.slice(at + 1).trim()] : [];
  });
}

/**
 * Who a request comes from, for counting wrong tokens. Behind our own proxy that is the last entry of
 * X-Forwarded-For, the one the proxy wrote; everything before it is whatever the client claimed.
 */
export function clientAddress(req: IncomingMessage, trustProxy: boolean): string {
  let address = req.socket.remoteAddress ?? '';
  if (trustProxy) {
    const forwarded = [req.headers['x-forwarded-for'] ?? []].flat().join(',').split(',').at(-1)!.trim();
    if (isIP(forwarded) !== 0) address = forwarded;
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  return isIP(address) === 6 ? network(address) : address;
}

/** One household or server usually has a whole /64 of IPv6 addresses, so those count as one. */
function network(address: string): string {
  const [head = '', tail] = address.split('%')[0]!.toLowerCase().split('::');
  const groups = head === '' ? [] : head.split(':');
  if (tail !== undefined) {
    const end = tail === '' ? [] : tail.split(':');
    // A dotted IPv4 ending stands for two groups.
    const length = end.length + (end.at(-1)?.includes('.') ? 1 : 0);
    while (groups.length < 8 - length) groups.push('0');
    groups.push(...end);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export class Auth {
  private readonly token: string;
  private readonly nowMs: () => number;
  private readonly trustProxy: boolean;
  private failures = new Map<string, number>();
  private windowStart = 0;

  constructor(token: string, nowMs: () => number, trustProxy = false) {
    this.token = token;
    this.nowMs = nowMs;
    this.trustProxy = trustProxy;
  }

  /** Wrong tokens count per address, whether sent to the login endpoint or as a bearer token. */
  checkToken(given: string, req: IncomingMessage): Access {
    const address = clientAddress(req, this.trustProxy);
    if (this.nowMs() - this.windowStart >= WINDOW_MS) {
      this.failures.clear();
      this.windowStart = this.nowMs();
    }
    const failed = this.failures.get(address) ?? 0;
    if (failed >= MAX_FAILURES) return 'limited';
    if (sameText(given, this.token)) return 'ok';
    this.failures.set(address, failed + 1);
    return 'denied';
  }

  check(req: IncomingMessage): Access {
    if (sessionValues(req.headers.cookie).some((value) => this.validSession(value))) return 'ok';
    const bearer = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '');
    return bearer ? this.checkToken(bearer[1]!, req) : 'denied';
  }

  /** The cookie is signed with the token instead of containing it; changing the token ends every session. */
  sessionCookie(secure: boolean): string {
    const expires = String(Math.floor(this.nowMs() / 1000) + SESSION_SECONDS);
    return `${COOKIE}=${expires}.${this.sign(expires)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Strict`
      + (secure ? '; Secure' : '');
  }

  private validSession(value: string): boolean {
    const [expires = '', signature = ''] = value.split('.');
    return sameText(signature, this.sign(expires)) && Number(expires) * 1000 > this.nowMs();
  }

  private sign(expires: string): string {
    return createHmac('sha256', this.token).update(`todoer-session:${expires}`).digest('base64url');
  }
}
