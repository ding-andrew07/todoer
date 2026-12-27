/** Web Push: the encryption of RFC 8291 (aes128gcm of RFC 8188), the VAPID header of RFC 8292, and the request itself. */
import { createCipheriv, createECDH, hkdfSync, randomBytes, sign } from 'node:crypto';

const CURVE = 'prime256v1';
const TOKEN_SECONDS = 12 * 3600;
const REQUEST_TIMEOUT_MS = 15_000;
/** Push services need not take bodies over 4096 bytes: 86 for the header, 16 for the tag, 1 for the end mark. */
export const MAX_PLAINTEXT = 4096 - 86 - 16 - 1;

/** Both base64url: the public key as an uncompressed point, the private one as 32 bytes. */
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessage {
  payload: string;
  /** How long the push service keeps it for a device that is offline. */
  ttlSeconds: number;
  /** A newer message with the same topic replaces one that is still waiting. At most 32 base64url characters. */
  topic?: string;
}

const bytes = (base64url: string): Buffer => Buffer.from(base64url, 'base64url');

export function createVapidKeys(): VapidKeys {
  const ecdh = createECDH(CURVE);
  const publicKey = ecdh.generateKeys('base64url');
  // Leading zeros are left out by getPrivateKey, but a JWK must have them.
  const privateKey = Buffer.from(ecdh.getPrivateKey('hex').padStart(64, '0'), 'hex').toString('base64url');
  return { publicKey, privateKey };
}

/** Whether these are keys a browser can have made. */
export function validTarget(p256dh: string, auth: string): boolean {
  const base64url = /^[\w-]+={0,2}$/;
  if (!base64url.test(p256dh) || !base64url.test(auth)) return false;
  if (bytes(p256dh).length !== 65 || bytes(p256dh)[0] !== 4 || bytes(auth).length !== 16) return false;
  try {
    const ecdh = createECDH(CURVE);
    ecdh.generateKeys();
    ecdh.computeSecret(bytes(p256dh));
    return true;
  } catch {
    return false;
  }
}

/** `fixed` only repeats the example of the RFC; a salt or sender key must never be used twice. */
export function encrypt(
  target: Pick<PushTarget, 'p256dh' | 'auth'>, plaintext: Buffer, fixed?: { salt: Buffer; privateKey: Buffer },
): Buffer {
  if (plaintext.length > MAX_PLAINTEXT) throw new Error('Push message is too long');
  const receiver = bytes(target.p256dh);
  const ecdh = createECDH(CURVE);
  if (fixed) ecdh.setPrivateKey(fixed.privateKey);
  else ecdh.generateKeys();
  const sender = ecdh.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);

  const derive = (secret: Uint8Array, from: Buffer, info: Buffer | string, length: number): Buffer =>
    Buffer.from(hkdfSync('sha256', secret, from, info, length));
  const secret = derive(ecdh.computeSecret(receiver), bytes(target.auth), Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]), 32);
  const key = derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = derive(secret, salt, 'Content-Encoding: nonce\0', 12);

  const header = Buffer.alloc(21);
  salt.copy(header);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(sender.length, 20);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  // 2 marks the last record, and there is only one.
  return Buffer.concat([header, sender, cipher.update(plaintext), cipher.update(Buffer.of(2)), cipher.final(), cipher.getAuthTag()]);
}

/** Proves to the push service that the message comes from the server the browser subscribed to. */
export function vapidHeader(endpoint: string, keys: VapidKeys, contact: string, nowMs: number): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + TOKEN_SECONDS, sub: contact };
  const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
  const point = bytes(keys.publicKey);
  const jwk = {
    kty: 'EC', crv: 'P-256', d: keys.privateKey,
    x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'),
  };
  const signature = sign('sha256', Buffer.from(text), { key: jwk, format: 'jwk', dsaEncoding: 'ieee-p1363' });
  return `vapid t=${text}.${signature.toString('base64url')}, k=${keys.publicKey}`;
}

const PUSH_HOSTS = [
  /^(fcm|android)\.googleapis\.com$/, // Chrome and other browsers built on it
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, // Firefox
  /^([a-z0-9-]+\.)+notify\.windows\.com$/, // Edge
  /^([a-z0-9-]+\.)*push\.apple\.com$/, // Safari
];

/** Only real push services, so a subscription cannot make the server call any other address. */
export function allowedEndpoint(endpoint: string, testOrigins: readonly string[] = []): boolean {
  if (endpoint.length > 2048 || !URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, origin, username, password } = new URL(endpoint);
  if (username || password) return false;
  if (testOrigins.includes(origin)) return true;
  return protocol === 'https:' && port === '' && PUSH_HOSTS.some((host) => host.test(hostname));
}

export interface PushReply {
  /** 0 when there was no answer. */
  status: number;
  /** How long the push service asks to wait. */
  retryAfterMs: number;
}

/** Sends one message. Never throws for a problem on the way, and never follows a redirect. */
export async function sendPush(
  target: PushTarget, message: PushMessage, keys: VapidKeys, contact: string, nowMs: number, signal?: AbortSignal,
): Promise<PushReply> {
  const body = encrypt(target, Buffer.from(message.payload));
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(target.endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Authorization: vapidHeader(target.endpoint, keys, contact, nowMs),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(message.ttlSeconds),
        // Without it Android may hold the message back while the phone sleeps.
        Urgency: 'high',
        ...(message.topic ? { Topic: message.topic } : {}),
      },
      body: new Uint8Array(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    await response.body?.cancel().catch(() => {});
    return { status: response.status, retryAfterMs: retryAfter(response.headers.get('retry-after'), nowMs) };
  } catch {
    return { status: 0, retryAfterMs: 0 };
  }
}

function retryAfter(value: string | null, nowMs: number): number {
  if (value === null) return 0;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - nowMs;
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}
