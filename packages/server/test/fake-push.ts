/** A push service on this computer that opens messages the way a browser does. */
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { atEnd } from './helpers.ts';

export interface Browser {
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  privateKey: Buffer;
}

export interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  message: Record<string, unknown>;
}

export interface FakePush {
  origin: string;
  received: Received[];
  /** Decides the status of the next requests; 201 unless set. */
  answer: (path: string) => number | [number, Record<string, string>] | Promise<number>;
  browser(name: string): Browser;
  /** Titles received at this path, in order. */
  titles(name: string): unknown[];
}

export async function fakePush(): Promise<FakePush> {
  const browsers = new Map<string, Browser>();
  const http = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
    const browser = browsers.get(req.url!);
    if (browser) {
      const message = JSON.parse(decrypt(Buffer.concat(chunks), browser).toString()) as Record<string, unknown>;
      fake.received.push({ path: req.url!, headers: req.headers, message });
    }
    const answer = await fake.answer(req.url!);
    const [status, headers] = Array.isArray(answer) ? answer : [answer, {}];
    res.writeHead(status, headers).end();
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  atEnd(() => new Promise<void>((resolve) => {
    http.close(() => resolve());
    http.closeAllConnections();
  }));
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const fake: FakePush = {
    origin,
    received: [],
    answer: () => 201,
    browser(name) {
      const ecdh = createECDH('prime256v1');
      const p256dh = ecdh.generateKeys('base64url');
      const browser = {
        subscription: { endpoint: `${origin}/${name}`, keys: { p256dh, auth: randomBytes(16).toString('base64url') } },
        privateKey: ecdh.getPrivateKey(),
      };
      browsers.set(`/${name}`, browser);
      return browser;
    },
    titles: (name) => fake.received.filter((r) => r.path === `/${name}`).map((r) => r.message.title),
  };
  return fake;
}

/** Written from the receiver's side of RFC 8291, sharing nothing with the code under test. */
export function decrypt(body: Buffer, browser: Browser): Buffer {
  const salt = body.subarray(0, 16);
  const keyLength = body[20]!;
  const sender = body.subarray(21, 21 + keyLength);
  const record = body.subarray(21 + keyLength);
  if (record.length > body.readUInt32BE(16)) throw new Error('More than one record');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(browser.privateKey);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), sender]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(sender), Buffer.from(browser.subscription.keys.auth, 'base64url'), info, 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const decipher = createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  const end = padded.lastIndexOf(2);
  if (end < 0 || padded.subarray(end + 1).some((b) => b !== 0)) throw new Error('Bad padding');
  return padded.subarray(0, end);
}

/** Checks the signature as a push service would, and returns the claims. */
export function readVapid(header: string, publicKey: string): { aud: string; exp: number; sub: string } {
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  if (!match || match[4] !== publicKey) throw new Error('Bad header');
  const point = Buffer.from(publicKey, 'base64url');
  const key = createPublicKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
  });
  const signed = Buffer.from(`${match[1]}.${match[2]}`);
  if (!verify('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(match[3]!, 'base64url'))) throw new Error('Bad signature');
  return JSON.parse(Buffer.from(match[2]!, 'base64url').toString()) as { aud: string; exp: number; sub: string };
}
