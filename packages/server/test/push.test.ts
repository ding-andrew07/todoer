import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Alert, Due, Patch } from '@todoer/core';
import { AlertSender } from '../src/alert-sender.ts';
import { PushStore } from '../src/push-store.ts';
import { Store } from '../src/store.ts';
import { allowedEndpoint, createVapidKeys, encrypt, MAX_PLAINTEXT, validTarget } from '../src/webpush.ts';
import { decrypt, fakePush, readVapid } from './fake-push.ts';
import type { Browser, FakePush } from './fake-push.ts';
import { atEnd, clockAt, postJson, push, start, tempFolder } from './helpers.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 08:00 in New York, 13:00 in Paris. */
const T0 = Date.parse('2026-03-20T12:00:00Z');
const b64 = (text: string): Buffer => Buffer.from(text, 'base64url');

afterEach(() => vi.restoreAllMocks());

describe('encryption', () => {
  it('repeats the example of RFC 8291', () => {
    const target = {
      p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    };
    const body = encrypt(target, Buffer.from('When I grow up, I want to be a watermelon'), {
      salt: b64('DGv6ra1nlYgDCS1FRnbzlw'), privateKey: b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
    });
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_'
      + 'yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
    const privateKey = b64('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94');
    expect(decrypt(body, { privateKey, subscription: { endpoint: '', keys: target } }).toString()).toBe('When I grow up, I want to be a watermelon');
  });

  it('uses a new salt and key every time, up to 4096 bytes', async () => {
    const browser = (await fakePush()).browser('a');
    const text = Buffer.alloc(MAX_PLAINTEXT, 'x');
    const one = encrypt(browser.subscription.keys, text);
    const two = encrypt(browser.subscription.keys, text);
    expect(one).toHaveLength(4096);
    expect(one.subarray(0, 16)).not.toEqual(two.subarray(0, 16));
    expect(one.subarray(21, 86)).not.toEqual(two.subarray(21, 86));
    expect(decrypt(one, browser)).toEqual(text);
    expect(() => encrypt(browser.subscription.keys, Buffer.alloc(MAX_PLAINTEXT + 1))).toThrow('too long');
  });

  it('knows real keys and push services from others', () => {
    const { publicKey } = createVapidKeys();
    const auth = 'BTBZMqHH6r4Tts7J_aSIgg';
    expect(validTarget(publicKey, auth)).toBe(true);
    const offCurve = Buffer.alloc(65, 1);
    offCurve[0] = 4;
    for (const [p, a] of [[publicKey, 'c2hvcnQ'], [publicKey.slice(4), auth], [offCurve.toString('base64url'), auth], ['', ''], ['!', '!']]) {
      expect(validTarget(p!, a!)).toBe(false);
    }
    for (const url of [
      'https://fcm.googleapis.com/fcm/send/x:y', 'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://wns2-par02p.notify.windows.com/w/?token=x', 'https://web.push.apple.com/x',
    ]) expect(allowedEndpoint(url), url).toBe(true);
    for (const url of [
      'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.example/x',
      'https://evil.example/fcm.googleapis.com', 'https://evilfcm.googleapis.com/x', 'https://notify.windows.com.evil.example/', 'https://127.0.0.1/',
      'https://169.254.169.254/latest', 'http://127.0.0.1:9000/x', 'file:///etc/passwd', 'nonsense', `https://fcm.googleapis.com/${'x'.repeat(2048)}`,
    ]) expect(allowedEndpoint(url), url.slice(0, 80)).toBe(false);
  });
});

/** The sender on a real database, with a clock and checks under the test's control. */
async function setUp(options: { folder?: string; fake?: FakePush } = {}) {
  const fake = options.fake ?? await fakePush();
  const dbPath = options.folder ? join(options.folder, 'todoer.sqlite') : ':memory:';
  const clock = { now: T0 };
  let store!: Store;
  let devices!: PushStore;
  let sender!: AlertSender;
  const open = (): void => {
    store = new Store(dbPath, clock.now);
    devices = new PushStore(dbPath);
    sender = new AlertSender({ store, push: devices, contact: 'https://todo.example.com', nowMs: () => clock.now });
  };
  const close = async (): Promise<void> => {
    await sender.stop();
    devices.close();
    store.close();
  };
  open();
  atEnd(() => close());
  let counter = 0;
  return {
    fake, clock,
    get devices() { return devices; },
    get sender() { return sender; },
    reopen: async (): Promise<void> => {
      await close();
      open();
    },
    /** Moves the clock and does what the timer would do then. */
    at: async (ms: number): Promise<void> => {
      clock.now = ms;
      await sender.check();
    },
    subscribe(name: string, timeZone = 'America/New_York'): Browser {
      const browser = fake.browser(name);
      const { endpoint, keys } = browser.subscription;
      devices.save({ endpoint, ...keys, timeZone, name, since: clock.now });
      return browser;
    },
    task(id: string, fields: Extract<Patch, { type: 'task' }>['fields']): void {
      store.merge([{ type: 'task', id, fields, clock: clockAt(clock.now, ++counter) }]);
    },
  };
}

const at = (date: string, string = 'x'): Due => ({ date, string, recurring: false });
const before = (minutesBefore: number): Alert[] => [{ id: 'a', type: 'relative', minutesBefore }];
const fixed = (time: string): Alert[] => [{ id: 'a', type: 'absolute', at: time }];

describe('due alerts', () => {
  it('sends each once, to every device in its own time zone, also across a restart', async () => {
    const t = await setUp({ folder: tempFolder() });
    t.subscribe('phone', 'America/New_York');
    t.subscribe('laptop', 'Europe/Paris');
    t.task('dentist', { title: 'Dentist', due: at('2026-03-20T15:00'), alerts: before(30) });

    await t.at(T0 + 89 * MINUTE);
    expect(t.fake.received).toEqual([]);
    await t.at(T0 + 90 * MINUTE);
    expect(t.fake.titles('laptop')).toEqual(['Dentist']);
    expect(t.fake.titles('phone')).toEqual([]);
    await t.reopen();
    await t.at(T0 + 91 * MINUTE);
    await t.at(T0 + 6.5 * HOUR);
    await t.reopen();
    await t.at(T0 + 6.5 * HOUR + 1000);
    expect(t.fake.titles('laptop')).toEqual(['Dentist']);
    expect(t.fake.titles('phone')).toEqual(['Dentist']);

    const { headers, message } = t.fake.received[1]!;
    expect(message).toEqual({ type: 'alert', taskId: 'dentist', title: 'Dentist', body: 'Today 3:00 PM', at: T0 + 6.5 * HOUR });
    expect(headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'high', ttl: '43200' });
    expect(headers.topic).toMatch(/^[\w-]{32}$/);
    const claims = readVapid(headers.authorization!, t.devices.keys.publicKey);
    expect(claims).toMatchObject({ aud: t.fake.origin, sub: 'https://todo.example.com' });
    expect(claims.exp * 1000 - t.clock.now).toBeLessThanOrEqual(24 * HOUR);
    expect(claims.exp * 1000).toBeGreaterThan(t.clock.now);
  });

  it('follows daylight saving changes', async () => {
    const t = await setUp();
    t.subscribe('phone', 'America/New_York');
    t.subscribe('laptop', 'Europe/Paris');
    t.clock.now = Date.parse('2026-03-01T00:00Z');
    // On the 27th, New York has changed its clocks and Paris has not; on the 30th both have.
    t.task('a', { title: 'A', alerts: fixed('2026-03-27T09:00') });
    t.task('b', { title: 'B', alerts: fixed('2026-03-30T09:00') });
    for (const time of ['2026-03-27T08:00Z', '2026-03-27T13:00Z', '2026-03-30T07:00Z', '2026-03-30T13:00Z']) {
      const count = t.fake.received.length;
      await t.at(Date.parse(time) - 1);
      expect(t.fake.received).toHaveLength(count);
      await t.at(Date.parse(time));
      expect(t.fake.received).toHaveLength(count + 1);
    }
    expect(t.fake.received.map((r) => `${r.path} ${r.message.title}`)).toEqual(['/laptop A', '/phone A', '/laptop B', '/phone B']);
  });

  it('sends late ones up to 30 minutes after downtime and drops older ones', async () => {
    const t = await setUp({ folder: tempFolder() });
    t.subscribe('phone');
    t.task('old', { title: 'Old', alerts: fixed('2026-03-20T09:00') });
    t.task('late', { title: 'Late', alerts: fixed('2026-03-20T09:01') });
    await t.reopen();
    await t.at(T0 + HOUR + 30 * MINUTE);
    expect(t.fake.titles('phone')).toEqual(['Late']);
  });

  it('counts back from a deadline and says so', async () => {
    const t = await setUp();
    t.subscribe('phone');
    t.task('tax', { title: 'Tax', deadline: '2026-03-21', alerts: [{ id: 'a', type: 'deadline', minutesBefore: 1440 }] });
    await t.at(T0 + HOUR);
    expect(t.fake.received.map((r) => r.message)).toMatchObject([{ taskId: 'tax', body: 'Deadline: Tomorrow' }]);
  });

  it('sends nothing from before the device subscribed or the alert was set', async () => {
    const t = await setUp();
    t.task('early', { title: 'Early', alerts: fixed('2026-03-20T08:10') });
    t.clock.now = T0 + 11 * MINUTE;
    t.subscribe('phone');
    t.task('past', { title: 'Past', due: at('2026-03-20T08:20'), alerts: before(10) });
    await t.at(T0 + 12 * MINUTE);
    expect(t.fake.received).toEqual([]);
  });

  it('cancels when the task is completed, deleted or moved', async () => {
    const t = await setUp();
    t.subscribe('phone');
    for (const id of ['done', 'gone', 'moved', 'kept']) {
      t.task(id, { title: id, due: at('2026-03-20T09:00'), alerts: before(0) });
    }
    await t.sender.check();
    t.clock.now += MINUTE;
    t.task('done', { completedAt: '2026-03-20T12:01:00.000Z' });
    t.task('gone', { deleted: true });
    t.task('moved', { due: at('2026-03-20T10:00') });
    await t.at(T0 + HOUR);
    expect(t.fake.titles('phone')).toEqual(['kept']);
    await t.at(T0 + 2 * HOUR);
    expect(t.fake.titles('phone')).toEqual(['kept', 'moved']);
  });

  it('notices a task completed while another alert is on its way', async () => {
    const t = await setUp();
    t.subscribe('phone');
    t.task('one', { title: 'One', alerts: fixed('2026-03-20T09:00') });
    t.task('two', { title: 'Two', alerts: fixed('2026-03-20T09:01') });
    t.fake.answer = () => {
      t.task('two', { completedAt: '2026-03-20T13:01:00.000Z' });
      return 201;
    };
    await t.at(T0 + HOUR + 2 * MINUTE);
    expect(t.fake.titles('phone')).toEqual(['One']);
  });

  it('keeps a long title within the size limit', async () => {
    const t = await setUp();
    t.subscribe('phone');
    const { fake } = t;
    for (const [i, title] of ['🌱'.repeat(5000), '\u0001'.repeat(5000), 'x'.repeat(20_000)].entries()) {
      t.task('i'.repeat(199) + i, { title, alerts: fixed('2026-03-20T09:00') });
    }
    await t.at(T0 + HOUR);
    expect(fake.received.map((r) => [...r.message.title as string].length)).toEqual([300, 300, 300]);
  });
});

describe('the timer', () => {
  it('sends at the right moment without anything else happening', async () => {
    const t = await setUp();
    t.subscribe('phone');
    t.task('a', { title: 'A', alerts: fixed('2026-03-20T09:00') });
    const offset = T0 + HOUR - 700 - Date.now();
    vi.spyOn(t.clock, 'now', 'get').mockImplementation(() => Date.now() + offset);
    let arrived = 0;
    t.fake.answer = () => {
      arrived = t.clock.now;
      return 201;
    };
    await t.sender.check();
    expect(t.fake.received).toEqual([]);
    await expect.poll(() => t.fake.titles('phone')).toEqual(['A']);
    expect(arrived - (T0 + HOUR)).toBeGreaterThanOrEqual(0);
    expect(arrived - (T0 + HOUR)).toBeLessThan(500);
  });
});

describe('trouble at the push service', () => {
  it('retries with growing pauses on 429, 5xx and no answer, and gives up after 30 minutes', async () => {
    const t = await setUp();
    t.subscribe('phone');
    t.task('a', { title: 'A', alerts: fixed('2026-03-20T09:00') });
    const due = T0 + HOUR;
    const tries = (): number => t.fake.received.length;
    t.fake.answer = () => 503;
    await t.at(due);
    await t.at(due + 4999);
    expect(tries()).toBe(1);
    await t.at(due + 5000);
    expect(tries()).toBe(2);
    await t.at(due + 14_999);
    expect(tries()).toBe(2);
    t.fake.answer = () => [429, { 'Retry-After': '600' }];
    await t.at(due + 15_000);
    expect(tries()).toBe(3);
    await t.at(due + 10 * MINUTE);
    expect(tries()).toBe(3);
    t.fake.answer = () => 201;
    await t.at(due + 11 * MINUTE);
    expect(tries()).toBe(4);
    await t.at(due + 12 * MINUTE);
    expect(tries()).toBe(4);

    t.task('b', { title: 'B', alerts: fixed('2026-03-20T12:00') });
    t.fake.answer = () => 500;
    for (let m = 0; m <= 60; m++) await t.at(T0 + 4 * HOUR + m * MINUTE);
    const given = tries();
    expect(given).toBeGreaterThan(8);
    expect(given).toBeLessThan(20);
    t.fake.answer = () => 201;
    await t.at(T0 + 6 * HOUR);
    expect(tries()).toBe(given);
  });

  it('retries by itself', async () => {
    const t = await setUp();
    t.subscribe('phone');
    t.task('a', { title: 'A', alerts: fixed('2026-03-20T09:00') });
    // The clock of the sender moves with real time from here on.
    const offset = T0 + HOUR - Date.now();
    vi.spyOn(t.clock, 'now', 'get').mockImplementation(() => Date.now() + offset);
    t.fake.answer = () => (t.fake.received.length === 1 ? 503 : 201);
    t.sender.changed();
    await expect.poll(() => t.fake.received.length, { timeout: 10_000 }).toBe(2);
  }, 15_000);

  it('removes the subscription on 404 and 410 only', async () => {
    const t = await setUp();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const name of ['404', '410', '403', '302']) t.subscribe(name);
    t.fake.answer = (path) => (path === '/302' ? [302, { Location: `${t.fake.origin}/elsewhere` }] : Number(path.slice(1)));
    t.task('a', { title: 'A', alerts: fixed('2026-03-20T09:00') });
    await t.at(T0 + HOUR);
    await t.at(T0 + HOUR + MINUTE);
    // Neither repeated nor redirected, and the log does not hold the secret address.
    expect(t.fake.received.map((r) => r.path).sort()).toEqual(['/302', '/403', '/404', '/410']);
    expect(t.devices.devices().map((d) => d.name).sort()).toEqual(['302', '403']);
    expect(error).toHaveBeenCalledTimes(2);
    expect(String(error.mock.calls)).not.toContain('/403');
  });

  it('does not let one stuck device hold up another', async () => {
    const t = await setUp();
    t.subscribe('stuck');
    t.subscribe('fine');
    t.task('a', { title: 'A', alerts: fixed('2026-03-20T09:00') });
    t.task('b', { title: 'B', alerts: fixed('2026-03-20T09:01') });
    let release = (): void => {};
    const held = new Promise<number>((resolve) => (release = () => resolve(201)));
    t.fake.answer = (path) => (path === '/stuck' ? held : 201);
    t.clock.now = T0 + HOUR + 2 * MINUTE;
    const done = t.sender.check();
    await expect.poll(() => t.fake.titles('fine')).toEqual(['A', 'B']);
    void t.sender.check();
    release();
    await done;
    expect(t.fake.titles('stuck')).toEqual(['A', 'B']);
  });
});

describe('push API', () => {
  const body = (browser: Browser, more: object = {}): object => ({ subscription: browser.subscription, timeZone: 'Europe/Paris', name: 'Phone', ...more });

  it('is off unless asked for', async () => {
    const folder = tempFolder();
    const { url } = await start({ dbPath: join(folder, 'todoer.sqlite') });
    expect((await fetch(`${url}/api/push/key`)).status).toBe(404);
    expect(readdirSync(folder).filter((name) => name.includes('push'))).toEqual([]);
  });

  it('subscribes, tests, sends when due and unsubscribes', async () => {
    const fake = await fakePush();
    let now = T0;
    const token = 'sample-token-for-tests-0123456789';
    const server = await start({ push: true, token, pushTestOrigins: [fake.origin], nowMs: () => now });
    const auth = { Authorization: `Bearer ${token}` };
    const post = (path: string, data: unknown, headers: Record<string, string> = auth): Promise<Response> =>
      postJson(`${server.url}/api/push/${path}`, data, headers);
    const phone = fake.browser('phone');
    expect((await post('subscribe', body(phone), {})).status).toBe(401);
    expect((await fetch(`${server.url}/api/push/key`)).status).toBe(401);
    const { publicKey } = await (await fetch(`${server.url}/api/push/key`, { headers: auth })).json() as { publicKey: string };
    expect(b64(publicKey)).toHaveLength(65);

    expect(await (await post('subscribe', body(phone, { timeZone: 'America/New_York' }))).json()).toEqual({ ok: true });
    // The same device again, now in another time zone.
    expect(await (await post('subscribe', body(phone))).json()).toEqual({ ok: true });
    const other = fake.browser('other');
    await post('subscribe', body(other));
    expect(await (await post('test', { endpoint: phone.subscription.endpoint })).json()).toEqual({ ok: true });
    expect(fake.received.map((r) => [r.path, r.message.type])).toEqual([['/phone', 'test']]);
    readVapid(fake.received[0]!.headers.authorization!, publicKey);
    expect(await (await post('unsubscribe', { endpoint: other.subscription.endpoint })).json()).toEqual({ ok: true });
    expect((await post('unsubscribe', { endpoint: 'https://unknown.example' })).status).toBe(200);
    expect((await post('test', { endpoint: other.subscription.endpoint })).status).toBe(404);

    server.sync(push({ type: 'task', id: 't', fields: { title: 'Call', alerts: fixed('2026-03-20T13:05') }, clock: clockAt(T0) }));
    now += 5 * MINUTE;
    // Any change makes the server look again at once.
    server.sync(push({ type: 'task', id: 'u', fields: { title: 'Other' }, clock: clockAt(T0) }));
    await expect.poll(() => fake.titles('phone')).toEqual(['Todoer', 'Call']);
    expect(fake.titles('other')).toEqual([]);

    fake.answer = () => 500;
    expect((await post('test', { endpoint: phone.subscription.endpoint })).status).toBe(502);
    fake.answer = () => 410;
    expect((await post('test', { endpoint: phone.subscription.endpoint })).status).toBe(404);
    fake.answer = () => 201;
    const count = fake.received.length;
    expect((await post('test', { endpoint: phone.subscription.endpoint })).status).toBe(404);
    expect(fake.received).toHaveLength(count);
  });

  it('refuses bad subscriptions and more than 20', async () => {
    const fake = await fakePush();
    const { url } = await start({ push: true, pushTestOrigins: [fake.origin] });
    const subscribe = async (data: unknown): Promise<number> => (await postJson(`${url}/api/push/subscribe`, data)).status;
    const good = fake.browser('x');
    const { endpoint, keys } = good.subscription;
    for (const bad of [
      null, [], {}, { subscription: null }, body(good, { timeZone: 'Mars/Base' }), body(good, { timeZone: '+01:00' }), body(good, { timeZone: 5 }),
      body(good, { name: 5 }), body(good, { name: 'x'.repeat(201) }), body(good, { subscription: { endpoint } }),
      body(good, { subscription: { endpoint, keys: { ...keys, auth: 'x' } } }), body(good, { subscription: { endpoint, keys: { ...keys, p256dh: 'x' } } }),
      body(good, { subscription: { endpoint: 'https://evil.example/x', keys } }), body(good, { subscription: { endpoint: 'http://127.0.0.1:1/x', keys } }),
      body(good, { subscription: { endpoint: 5, keys } }),
    ]) expect(await subscribe(bad), JSON.stringify(bad)).toBe(400);
    expect((await fetch(`${url}/api/push/subscribe`)).status).toBe(405);
    expect((await postJson(`${url}/api/push/nope`, {})).status).toBe(404);

    const all = Array.from({ length: 21 }, (_, i) => body(fake.browser(`b${i}`)));
    for (const one of all.slice(0, 20)) expect(await subscribe(one)).toBe(200);
    expect(await subscribe(all[20])).toBe(409);
    expect(await subscribe(all[0])).toBe(200);
    await expect(start({ push: true, pushTestOrigins: ['http://10.0.0.1:8000'] })).rejects.toThrow('this computer');
  });

  it('keeps its keys, never logs them, and does not replace damaged ones', async () => {
    const folder = tempFolder();
    const dbPath = join(folder, 'todoer.sqlite');
    const file = join(folder, 'todoer-push-keys.json');
    const key = async (): Promise<string> => {
      const server = await start({ dbPath, push: true });
      const { publicKey } = await (await fetch(`${server.url}/api/push/key`)).json() as { publicKey: string };
      await server.close();
      return publicKey;
    };
    const first = await key();
    expect(await key()).toBe(first);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.slice(0, 40));
    await expect(start({ dbPath, push: true })).rejects.toThrow('damaged');
    writeFileSync(file, text);
    expect(await key()).toBe(first);
  });
});
