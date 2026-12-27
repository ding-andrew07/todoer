/** Push messages without a real push service: a fake one on this computer, and a browser that subscribes to it. */
import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page, Worker } from '@playwright/test';

export interface FakePush {
  origin: string;
  /** What was sent, still encrypted. */
  bodies: Buffer[];
  /** The answer to the next ones. */
  status: number;
  close(): Promise<void>;
}

export async function startPush(): Promise<FakePush> {
  const http = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
    push.bodies.push(Buffer.concat(chunks));
    res.writeHead(push.status).end();
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const push: FakePush = {
    origin: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, bodies: [], status: 201,
    close: () => new Promise((resolve) => {
      http.close(() => resolve());
      http.closeAllConnections();
    }),
  };
  return push;
}

/** Has pages subscribe at `endpoint`. Call before they open. */
export async function fakeSubscriptions(target: Page | BrowserContext, endpoint: string): Promise<void> {
  await target.addInitScript((endpoint) => {
    const b64 = (buffer: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    type Kept = { p256dh: string; auth: string; secret: string; key: string } | null;
    const read = (): Kept => JSON.parse(localStorage.getItem('test.push') ?? 'null') as Kept;
    const make = (kept: NonNullable<Kept>): unknown => ({
      endpoint,
      options: { applicationServerKey: Uint8Array.from(atob(kept.key), (c) => c.charCodeAt(0)).buffer },
      toJSON: () => ({ endpoint, keys: { p256dh: kept.p256dh, auth: kept.auth } }),
      unsubscribe: async () => { localStorage.removeItem('test.push'); return true; },
    });
    PushManager.prototype.getSubscription = async () => { const kept = read(); return (kept && make(kept)) as PushSubscription | null; };
    PushManager.prototype.subscribe = async (options) => {
      if (localStorage.getItem('test.pushFails')) throw new DOMException('Registration failed', 'AbortError');
      const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const kept = {
        p256dh: b64(await crypto.subtle.exportKey('raw', pair.publicKey)), auth: b64(crypto.getRandomValues(new Uint8Array(16)).buffer),
        secret: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d!, key: btoa(String.fromCharCode(...(options!.applicationServerKey as Uint8Array))),
      };
      localStorage.setItem('test.push', JSON.stringify(kept));
      return make(kept) as PushSubscription;
    };
  }, endpoint);
}

/** Opens a message with the keys this page subscribed with. */
export async function readMessage(page: Page, body: Buffer): Promise<string> {
  const { p256dh, auth, secret } = await page.evaluate(() => JSON.parse(localStorage.getItem('test.push')!) as Record<string, string>);
  return decrypt(body, p256dh!, auth!, secret!);
}

/** Opens a message with the keys of the browser it was meant for (RFC 8291). */
function decrypt(body: Buffer, p256dh: string, auth: string, secret: string): string {
  const sender = body.subarray(21, 21 + body[20]!);
  const record = body.subarray(21 + sender.length);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(secret, 'base64url'));
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(p256dh, 'base64url'), sender]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(sender), Buffer.from(auth, 'base64url'), info, 32));
  const derive = (use: string, length: number): Buffer =>
    Buffer.from(hkdfSync('sha256', ikm, body.subarray(0, 16), `Content-Encoding: ${use}\0`, length));
  const cipher = createDecipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12));
  cipher.setAuthTag(record.subarray(-16));
  const text = Buffer.concat([cipher.update(record.subarray(0, -16)), cipher.final()]).toString();
  return text.slice(0, text.lastIndexOf('}') + 1);
}

/** Hands a push message to the worker as Chrome does when one arrives. */
export async function deliver(page: Page, origin: string, data: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const registered = new Promise<string>((resolve) => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => { if (registrations[0]) resolve(registrations[0].registrationId); });
  });
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId: await registered, data });
}

export const shown = (page: Page): Promise<{ title: string; body: string; tag: string }[]> => page.evaluate(async () =>
  (await (await navigator.serviceWorker.ready).getNotifications()).map(({ title, body, tag }) => ({ title, body, tag })));

const openWorker = async (page: Page): Promise<Worker> => page.context().serviceWorkers()[0] ?? page.context().waitForEvent('serviceworker');

/** What a tap on the first notification with this tag does. */
export async function tapNotification(page: Page, tag: string): Promise<void> {
  const worker = await openWorker(page);
  await worker.evaluate(async (wanted) => {
    const scope = self as unknown as { registration: ServiceWorkerRegistration };
    const [notification] = await scope.registration.getNotifications({ tag: wanted });
    const Event = (self as unknown as { NotificationEvent: new (type: string, init: object) => globalThis.Event }).NotificationEvent;
    self.dispatchEvent(new Event('notificationclick', { notification }));
  }, tag);
}
