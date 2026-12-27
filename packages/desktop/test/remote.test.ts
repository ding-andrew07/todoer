import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test, vi } from 'vitest';
import { inboxId, locate } from '@todoer/core';
import type { Command, Patch } from '@todoer/core';
import { createServer, SyncError } from '@todoer/server';
import type { SyncRequest, TodoerServer } from '@todoer/server';
import { restoreBackup } from '../../server/src/restore.ts';
import { parseAddress } from '../src/remote-http.ts';
import { checkRemote, RemoteLink } from '../src/remote.ts';
import type { RemoteLinkOptions } from '../src/remote.ts';
import { Device, onCleanup, tempFolder } from './helpers.ts';

const PASSWORD = 'an-invented-password';

/** Everything a server holds, with clocks. */
function contents(server: TodoerServer): Record<string, string> {
  const all: Record<string, string> = {};
  for (let cursor = 0, more = true; more;) {
    const reply = server.sync({ deviceId: 'check', cursor, patches: [] });
    for (const { type, id, fields, clock } of reply.patches) {
      for (const [field, value] of Object.entries(fields)) all[`${type}:${id}:${field}`] = `${clock} ${JSON.stringify(value)}`;
    }
    ({ cursor, more } = reply);
  }
  return Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** A server that can be stopped and started again on the same port, with its data in a file. */
class Side {
  readonly db: string;
  readonly token: string | undefined;
  server!: TodoerServer;
  port = 0;
  running = false;
  readonly streams = new Set<() => void>();
  nowMs: () => number = Date.now;

  constructor(folder: string, name: string, token?: string) {
    this.db = join(folder, `${name}.sqlite`);
    this.token = token;
  }

  async start(): Promise<this> {
    this.server = await createServer({ dbPath: this.db, port: this.port, host: '127.0.0.1', token: this.token, nowMs: () => this.nowMs() });
    this.port = this.server.port;
    this.running = true;
    return this;
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    for (const end of [...this.streams]) end();
    await this.server.close();
  }
}

/**
 * Answers as the server's HTTP side does, without a connection. On Windows, Node 24.15 sometimes dies in
 * uv_tcp_connect when it connects to 127.0.0.1, also in a script with nothing but node:net; a test that
 * connects thousands of times would hit that.
 */
async function direct(side: Side, { path, request }: Sent, init: RequestInit): Promise<Response> {
  await new Promise((resolve) => setImmediate(resolve));
  init.signal?.throwIfAborted();
  const { server } = side;
  if (!side.running) throw new Error('Refused');
  if (path === '/api/sync') {
    try {
      return new Response(JSON.stringify(server.sync(request)));
    } catch (error) {
      if (!(error instanceof SyncError)) throw error;
      return refuse(error.status, { error: error.code, index: error.index });
    }
  }
  return new Response(new ReadableStream({
    start(stream) {
      const send = (cursor: number): void => stream.enqueue(new TextEncoder().encode(`data: {"cursor":${cursor}}\n\n`));
      const end = (): void => {
        stop();
        side.streams.delete(end);
        try { stream.error(new Error('Closed')); } catch { /* already */ }
      };
      const stop = server.onChange(send);
      side.streams.add(end);
      init.signal?.addEventListener('abort', end);
      let { cursor, more } = server.sync({ deviceId: 'x', cursor: 0, patches: [] });
      while (more) ({ cursor, more } = server.sync({ deviceId: 'x', cursor, patches: [] }));
      send(cursor);
    },
  }));
}

interface Sent { path: string; bytes: number; request: SyncRequest }
type Respond = (sent: Sent, go: () => Promise<Response>) => Promise<Response>;

class World {
  readonly folder = tempFolder();
  readonly pc = new Side(this.folder, 'pc');
  readonly cloud: Side;
  readonly stateFile = join(this.folder, 'remote.json');
  readonly sent: Sent[] = [];
  /** Stands between the link and the server. */
  respond: Respond = (_sent, go) => go();
  /** Over a real port, or see `direct`. */
  ports = false;
  link!: RemoteLink;
  desk!: Device;
  phone!: Device;

  constructor(token = PASSWORD) {
    this.cloud = new Side(this.folder, 'cloud', token);
  }

  async start(): Promise<this> {
    onCleanup(async () => {
      await this.link?.stop();
      await this.pc.stop();
      await this.cloud.stop();
    });
    await this.pc.start();
    await this.cloud.start();
    this.devices();
    return this;
  }

  devices(): void {
    this.desk = new Device(this.pc.server, 'desk', () => this.pc.nowMs());
    this.phone = new Device(this.cloud.server, 'phone', () => this.cloud.nowMs());
  }

  connect(options: Partial<RemoteLinkOptions> = {}): RemoteLink {
    this.link = new RemoteLink({
      local: this.pc.server, address: `http://127.0.0.1:${this.cloud.port}`, password: PASSWORD, stateFile: this.stateFile,
      retryDelay: () => 5, clockRetryMs: 20,
      fetch: (url, init) => {
        const body = typeof init.body === 'string' ? init.body : '';
        const sent = { path: new URL(url).pathname, bytes: Buffer.byteLength(body), request: body ? JSON.parse(body) as SyncRequest : { deviceId: '', cursor: 0, patches: [] } };
        this.sent.push(sent);
        return this.respond(sent, () => (this.ports ? fetch(url, init) : direct(this.cloud, sent, init)));
      },
      ...options,
    });
    this.link.start();
    return this.link;
  }

  async same(): Promise<void> {
    await vi.waitFor(() => {
      expect(this.link.status()).toMatchObject({ waiting: 0, busy: false, error: null });
      expect(contents(this.pc.server)).toEqual(contents(this.cloud.server));
    }, { timeout: 10_000, interval: 10 });
  }

  get syncs(): Sent[] {
    return this.sent.filter((s) => s.path === '/api/sync');
  }
}

const world = (): Promise<World> => new World().start();
function overPorts(token?: string): Promise<World> {
  const w = new World(token);
  w.ports = true;
  return w.start();
}
const inbox: Command = { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true };
const add = (title: string, more: Partial<Extract<Command, { type: 'task.add' }>> = {}): Command => ({ type: 'task.add', title, projectId: 'inbox', ...more });
const refuse = (status: number, body: unknown = {}, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers });

test.each([
  ['https://todo.example.com', 'https://todo.example.com'], [' Todo.Example.com/ ', 'https://todo.example.com'], ['todo.example.com:8443', 'https://todo.example.com:8443'],
  ['https://todo.example.com/#/home', 'https://todo.example.com'], ['localhost:4500', 'http://localhost:4500'], ['http://127.0.0.1:4500', 'http://127.0.0.1:4500'],
  ['http://[::1]:4500', 'http://[::1]:4500'], ['localhost.example.com', 'https://localhost.example.com'],
])('the address %s is %s', (typed, origin) => expect(parseAddress(typed)).toBe(origin));

test.each([
  'http://todo.example.com', 'http://localhost.example.com', 'http://localhost@example.com', 'ftp://todo.example.com', 'https://me:secret@todo.example.com', '', 'https://',
  'javascript:alert(1)//://', 'http://192.168.1.5:4500', 'http://127.0.0.1:4600',
])('the address %j is refused', (typed) => expect(() => parseAddress(typed, 4600)).toThrow());

test.each([
  ['DEPTH_ZERO_SELF_SIGNED_CERT', 'not safe'], ['ERR_TLS_CERT_ALTNAME_INVALID', 'not safe'], ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'not safe'],
  ['ENOTFOUND', 'not found'], ['ECONNREFUSED', 'does not answer'], ['UND_ERR_SOCKET', 'does not answer'],
])('%s is explained in plain words, without the password', async (code, words) => {
  const failing = checkRemote('https://todo.example.com', PASSWORD, async (_url, init) => {
    throw Object.assign(new TypeError(`fetch failed ${JSON.stringify(init.headers)}`), { cause: Object.assign(new Error('x'), { code }) });
  });
  const error = await failing.then(() => null, (e: Error) => e);
  expect(error!.message).toContain(words);
  expect(`${error!.stack} ${JSON.stringify(error)}`).not.toContain(PASSWORD);
});

describe('two servers', () => {
  test('that both have data keep all of it, and later changes go both ways', async () => {
    const w = await overPorts();
    await w.desk.run(inbox, add('From the desk'));
    await w.phone.run(inbox, add('From the phone'));
    w.connect();
    await w.same();
    expect(await w.desk.titles()).toEqual(['From the desk', 'From the phone']);

    await w.desk.run(add('Later at the desk'));
    await vi.waitFor(async () => expect(await w.phone.titles()).toContain('Later at the desk'), { timeout: 3000 });
    // Comes through the event stream.
    await w.phone.run(add('Later on the phone'));
    await vi.waitFor(async () => expect(await w.desk.titles()).toContain('Later on the phone'), { timeout: 3000 });
    await w.same();
    expect(w.link.status().lastSync).toBeGreaterThan(Date.now() - 10_000);
    expect(readFileSync(w.stateFile, 'utf8')).not.toContain(PASSWORD);
  });

  test('carry people and their timelines, changed on both sides', async () => {
    const w = await overPorts();
    await w.desk.run(
      inbox, { type: 'project.add', id: 'p', name: 'Career' }, { type: 'section.add', id: 'n', projectId: 'p', name: 'Network' },
      { type: 'section.update', id: 'n', fields: { people: true } }, { type: 'task.add', id: 'ann', title: 'Ann', sectionId: 'n' },
      { type: 'contact.add', id: 'c', personId: 'ann', date: '2026-02-01', kind: 'met', note: 'Tea' },
    );
    w.connect();
    await w.same();
    await w.phone.run({ type: 'contact.update', id: 'c', fields: { note: 'Coffee' } }, { type: 'contact.add', id: 'd', personId: 'ann', date: '2026-02-05', kind: 'call' });
    await w.desk.run({ type: 'contact.update', id: 'c', fields: { kind: 'message' } }, { type: 'task.update', id: 'ann', fields: { keepInTouch: 3 } });
    await vi.waitFor(async () => {
      for (const side of [w.desk, w.phone]) {
        const { contacts, tasks } = await side.state();
        expect(contacts.get('c')).toMatchObject({ note: 'Coffee', kind: 'message' });
        expect(contacts.get('d')).toMatchObject({ kind: 'call' });
        expect(tasks.get('ann')!.keepInTouch).toBe(3);
      }
    }, { timeout: 5000 });
    await w.same();
  });

  test('do not send changes back and forth', async () => {
    const w = await world();
    await w.desk.run(inbox);
    w.connect();
    await w.same();
    await vi.waitFor(() => expect(w.sent.some((s) => s.path === '/api/events')).toBe(true));
    w.sent.length = 0;
    await w.desk.run(add('A'));
    await w.same();
    await w.phone.run(add('B'));
    await vi.waitFor(async () => expect(await w.desk.titles()).toEqual(['A', 'B']));
    await w.same();
    // A echo would come within this next round trip.
    await w.desk.run(add('C'));
    await vi.waitFor(async () => expect(await w.phone.titles()).toEqual(['A', 'B', 'C']));
    await w.same();
    expect(w.syncs.length).toBeLessThanOrEqual(6);
    const sent = w.syncs.flatMap((s) => s.request.patches.map((p) => (p.fields as { title?: string }).title));
    expect(sent).toEqual(['A', 'C']);
  });

  test('a large copy goes over in parts the server takes, and a restart does not send it again', async () => {
    const w = await overPorts();
    const text = 'é'.repeat(20_000);
    await w.desk.run(inbox, ...Array.from({ length: 80 }, (_, i) => add(`Task ${i}`, { description: text })));
    w.connect();
    await w.same();
    expect(w.syncs.length).toBeGreaterThan(3);
    expect(Math.max(...w.syncs.map((s) => s.bytes))).toBeLessThan(1024 * 1024);

    await w.link.stop();
    w.sent.length = 0;
    w.connect();
    await w.same();
    expect(w.syncs.flatMap((s) => s.request.patches)).toEqual([]);
  });

  test.each([1, 2, 3])('a stop after part %i of a large copy loses nothing', async (parts) => {
    const w = await world();
    const text = 'x'.repeat(100_000);
    await w.desk.run(inbox, ...Array.from({ length: 30 }, (_, i) => add(`Task ${i}`, { description: text })));
    let left = parts;
    w.respond = async (sent, go) => {
      if (sent.request.patches.length > 0 && left-- <= 0) throw new Error('Offline');
      const response = await go();
      // Made while a request is on its way.
      if (sent.request.patches.length > 0) await w.desk.run(add(`Meanwhile ${left}`));
      return response;
    };
    w.connect();
    await vi.waitFor(() => expect(w.link.status().error).not.toBeNull(), { timeout: 5000 });
    expect(w.link.status().waiting).toBeGreaterThan(0);
    await w.link.stop();
    w.respond = (_sent, go) => go();
    w.connect();
    await w.same();
    expect(await w.phone.titles()).toHaveLength(30 + parts);
  });

  test('a smaller limit on the way is respected, down to single fields', async () => {
    const w = await world();
    await w.desk.run(inbox, ...Array.from({ length: 30 }, (_, i) => add(`Task ${i}`)), add('Long', { id: 'long', description: 'x'.repeat(50_000) }));
    w.respond = (sent, go) => (sent.bytes > 10_000 ? Promise.resolve(refuse(413)) : go());
    w.connect();
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ waiting: 0, busy: false, refusedCount: 1 }), { timeout: 5000 });
    expect(w.link.status().refused).toEqual([{ what: 'Task "Long", description', reason: 'It is too large for the server.' }]);
    expect(await w.phone.titles()).toHaveLength(31);
    // Again too long and shortened before that was refused, as when offline: nothing is left to report.
    w.respond = () => Promise.reject(new Error('Offline'));
    await w.desk.run({ type: 'task.update', id: 'long', fields: { description: 'y'.repeat(50_000) } });
    await vi.waitFor(() => expect(w.link.status().error).not.toBeNull());
    await w.desk.run({ type: 'task.update', id: 'long', fields: { description: 'Shorter' } });
    w.respond = (sent, go) => (sent.bytes > 10_000 ? Promise.resolve(refuse(413)) : go());
    await w.same();
    expect(w.link.status().refusedCount).toBe(0);
    // Shortened: the held one is forgotten.
    await w.desk.run({ type: 'task.update', id: 'long', fields: { description: 'z'.repeat(50_000) } });
    await vi.waitFor(() => expect(w.link.status().refusedCount).toBe(1));
    await w.desk.run({ type: 'task.update', id: 'long', fields: { description: 'Short' } });
    await w.same();
    expect(w.link.status().refusedCount).toBe(0);
  });

  test('days offline: everything waits, also over restarts', async () => {
    const w = await overPorts();
    await w.desk.run(inbox);
    w.connect();
    await w.same();
    await w.cloud.stop();
    await w.desk.run(add('One'));
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ waiting: 1, error: expect.stringContaining('does not answer') }));
    await w.link.stop();
    await w.desk.run(add('Two'));
    w.connect();
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ waiting: 2, error: expect.any(String) }));
    await w.cloud.start();
    w.devices();
    await w.same();
    expect(await w.phone.titles()).toEqual(['One', 'Two']);
  });

  test('a wrong password stops the attempts until it is corrected', async () => {
    const w = await overPorts();
    await w.desk.run(inbox, add('A'));
    w.connect({ password: 'not-the-right-one' });
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ needsPassword: true, busy: false, error: 'The server does not accept the password.' }));
    const tries = w.sent.length;
    await w.desk.run(add('B'));
    expect(w.link.status().waiting).toBeGreaterThan(1);
    expect(w.sent.length).toBe(tries);
    await w.link.stop();
    w.connect();
    await w.same();
  });

  test('a password with spaces and other letters works', async () => {
    const password = 'vier schöne Äpfel ☕';
    const w = await overPorts(password);
    await w.phone.run(inbox, add('A'));
    await checkRemote(`http://127.0.0.1:${w.cloud.port}`, password);
    await expect(checkRemote(`http://127.0.0.1:${w.cloud.port}`, `${password}!`)).rejects.toThrow('does not accept the password');
    w.connect({ password });
    await w.same();
    await w.phone.run(add('B'));
    await vi.waitFor(async () => expect(await w.desk.titles()).toEqual(['A', 'B']));
  });

  test('redirects are not followed, and other servers are recognized', async () => {
    const seen: string[] = [];
    let answer: { status: number; headers?: Record<string, string>; body?: string } = { status: 200, body: '<html>' };
    const listen = async (): Promise<string> => {
      const http = createHttpServer((req, res) => {
        seen.push(`${req.headers.host} ${req.headers.authorization}`);
        res.writeHead(answer.status, answer.headers).end(answer.body);
      });
      await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
      onCleanup(() => new Promise((resolve) => http.close(resolve)));
      return `127.0.0.1:${(http.address() as AddressInfo).port}`;
    };
    const [asked, elsewhere] = [await listen(), await listen()];
    await expect(checkRemote(`http://${asked}`, PASSWORD)).rejects.toThrow('not a Todoer server');
    for (const status of [301, 302, 303, 307, 308]) {
      answer = { status, headers: { Location: `http://${elsewhere}/api/sync` } };
      await expect(checkRemote(`http://${asked}`, PASSWORD)).rejects.toThrow('another address');
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen)).toEqual(new Set([`${asked} Bearer ${PASSWORD}`]));
  });

  test('one value an older server does not take is kept and reported, the rest goes over', async () => {
    const w = await overPorts();
    let old = true;
    w.respond = (sent, go) => {
      const index = sent.request.patches.findIndex((p) => 'reminder' in p.fields && p.fields.reminder === true);
      return old && index >= 0 ? Promise.resolve(refuse(400, { error: 'invalid_patch', index })) : go();
    };
    await w.desk.run(inbox, add('A'), add('Special', { id: 's', reminder: true }), add('B'));
    w.connect();
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ busy: false, waiting: 0, error: null, refusedCount: 1 }));
    expect(w.link.status().refused[0]!.what).toBe('Task "Special", reminder');
    expect(await w.phone.titles()).toEqual(['A', 'B', 'Special']);
    // Kept over a restart, and taken once the server is updated.
    await w.link.stop();
    w.connect();
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ busy: false, refusedCount: 1 }));
    await w.link.stop();
    old = false;
    w.connect();
    await w.same();
    expect(w.link.status().refusedCount).toBe(0);
    expect((await w.phone.task('Special'))!.reminder).toBe(true);
  });

  test('one value of a newer server that this app does not know is kept, the rest is stored', async () => {
    const w = await world();
    await w.phone.run(inbox, add('A', { id: 'a' }), add('B'));
    let strange = true;
    w.respond = async (_sent, go) => {
      const response = await go();
      const text = await response.clone().text().catch(() => '');
      if (!strange || !text.includes('"title":"A"')) return response;
      const reply = JSON.parse(text) as { patches: Patch[] };
      for (const p of reply.patches) if (p.id === 'a' && 'title' in p.fields) Object.assign(p.fields, { mood: 'good' });
      return new Response(JSON.stringify(reply));
    };
    const stream = w.respond;
    w.respond = (sent, go) => (sent.path === '/api/sync' ? stream(sent, go) : go());
    w.connect();
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ busy: false, refusedCount: 1 }));
    expect(w.link.status().refused[0]!.what).toBe('Task "A", mood');
    expect(await w.desk.titles()).toEqual(['A', 'B']);
    strange = false;
    await w.link.stop();
    w.connect();
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ busy: false, refusedCount: 1 }));
  });

  test('changes from a clock that is ahead wait, on either side, without holding up others', async () => {
    const w = await world();
    const ahead = 3600_000;
    await w.desk.run(inbox, add('Right time'));
    let pcAhead = ahead;
    let cloudAhead = 0;
    w.pc.nowMs = () => Date.now() + pcAhead;
    w.cloud.nowMs = () => Date.now() + cloudAhead;
    await w.desk.run(...Array.from({ length: 40 }, (_, i) => add(`Ahead ${i}`)));
    w.connect();
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ busy: false, waiting: 40, refusedCount: 0, error: expect.stringMatching(/^40 changes wait.*clock/) }));
    expect(await w.phone.titles()).toEqual(['Right time']);
    expect(w.syncs.length).toBeLessThan(15);
    // An hour later.
    cloudAhead = ahead;
    await w.same();
    expect(await w.phone.titles()).toHaveLength(41);

    cloudAhead = 2 * ahead;
    await w.phone.run(add('Phone is right, computer is behind'));
    await vi.waitFor(() => expect(w.link.status()).toMatchObject({ busy: false, waiting: 0, error: expect.stringMatching(/^1 change waits.*clock/) }));
    pcAhead = 2 * ahead;
    await w.same();
    expect(await w.desk.titles()).toHaveLength(42);
  });

  test.each(['cloud', 'pc'] as const)('a backup restored on the %s loses nothing', async (name) => {
    const w = await world();
    await w.desk.run(inbox, add('Before'));
    w.connect();
    await w.same();
    await w.link.stop();
    const side = w[name];
    await side.stop();
    const backup = join(w.folder, 'copy.sqlite');
    copyFileSync(side.db, backup);
    await side.start();
    w.devices();
    w.connect();
    await w.desk.run(add('After, desk'));
    await w.phone.run(add('After, phone'));
    await w.same();
    await w.link.stop();
    await side.stop();
    restoreBackup(side.db, backup, Date.now());
    await side.start();
    w.devices();
    // The restored server gets new changes before the link sees it.
    await w[name === 'pc' ? 'desk' : 'phone'].run(add('Since the restore'));
    w.connect();
    await w.same();
    expect(await w.phone.titles()).toEqual(['After, desk', 'After, phone', 'Before', 'Since the restore']);
  });

  test('a brand new database on either side is filled again', async () => {
    const w = await world();
    await w.desk.run(inbox, add('A'));
    w.connect();
    await w.same();
    for (const side of [w.cloud, w.pc]) {
      if (side === w.pc) await w.link.stop();
      await side.stop();
      for (const end of ['', '-wal', '-shm']) rmSync(side.db + end, { force: true });
      await side.start();
      w.devices();
      if (side === w.pc) w.connect();
      await w.same();
      expect(await w.desk.titles()).toEqual(['A']);
    }
  });
});

describe('Inbox', () => {
  const imported: Command[] = [
    { type: 'project.add', id: 'td-7', name: 'Inbox', isInbox: true },
    { type: 'task.add', title: 'Imported', projectId: 'td-7' },
  ];
  const own: Command[] = [
    inbox, add('Own'), { type: 'section.add', id: 'sec', projectId: 'inbox', name: 'Errands' }, { type: 'task.add', title: 'In a section', sectionId: 'sec' },
  ];

  test.each([['the default and an imported one', own, imported], ['an imported one and the default', imported, own], ['twice the default', own, [inbox, add('Other')]],
    ['two imported ones', imported, [{ type: 'project.add', id: 'td-3', name: 'Inbox', isInbox: true }, { type: 'task.add', title: 'Third', projectId: 'td-3' }] as Command[]]])('%s become one', async (_name, desk, phone) => {
    const w = await world();
    await w.desk.run(...desk);
    await w.phone.run(...phone);
    const titles = [...await w.desk.titles(), ...await w.phone.titles()].sort();
    w.connect();
    await w.same();
    for (const device of [w.desk, w.phone]) {
      const state = await device.state();
      expect([...state.projects.values()].filter((p) => p.isInbox && !p.deleted)).toHaveLength(1);
      const tasks = [...state.tasks.values()];
      expect(tasks.map((t) => t.title).sort()).toEqual(titles);
      expect(tasks.every((t) => locate(state, t).projectId === inboxId(state))).toBe(true);
      const inSection = tasks.find((t) => t.title === 'In a section');
      if (inSection) expect(locate(state, inSection).sectionId).toBe('sec');
    }
  });

  test('sections of a default Inbox that was deleted before come along', async () => {
    const w = await world();
    // What the app leaves behind after an import.
    await w.desk.run(inbox, ...imported);
    const at = Date.now();
    w.pc.server.sync({ deviceId: 'x', cursor: 0, patches: [{ type: 'project', id: 'inbox', fields: { deleted: true }, clock: `${String(at).padStart(15, '0')}-00500-x` }] });
    await w.phone.run(...own);
    w.connect();
    await w.same();
    const state = await w.phone.state();
    expect(inboxId(state)).toBe('td-7');
    expect(locate(state, (await w.phone.task('In a section'))!)).toEqual({ projectId: 'td-7', sectionId: 'sec', parentId: null });
    expect(locate(state, (await w.phone.task('Own'))!).projectId).toBe('td-7');
  });
});

type Step =
  | { do: 'edit'; side: 'desk' | 'phone'; task: number; what: 'title' | 'priority' | 'complete' | 'delete' | 'move' }
  | { do: 'outage' | 'online' | 'restart cloud' | 'restart link' | 'crash' | 'restart pc' | 'lose reply' | 'lose request' | 'wait' };

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({
    do: fc.constant('edit' as const), side: fc.constantFrom('desk' as const, 'phone' as const), task: fc.integer({ min: 0, max: 5 }),
    what: fc.constantFrom('title' as const, 'priority' as const, 'complete' as const, 'delete' as const, 'move' as const),
  }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constantFrom('outage' as const, 'online' as const, 'restart cloud' as const, 'restart link' as const, 'crash' as const, 'restart pc' as const, 'lose reply' as const, 'lose request' as const, 'wait' as const) }) },
);

test.each([['', false, 60], [' over real ports', true, 4]])('random edits with outages, crashes and restarts end the same on both sides%s', { timeout: 120_000 }, async (_name, ports, numRuns) => {
  let n = 0;
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 5, maxLength: 25 }), async (steps) => {
    const w = await (ports ? overPorts() : world());
    let online = true;
    let lose: 'reply' | 'request' | null = null;
    w.respond = async (_sent, go) => {
      const how = lose;
      lose = null;
      if (!online || how === 'request') throw new Error('Offline');
      const response = await go();
      if (how === 'reply') throw new Error('Cut off');
      return response;
    };
    const made = new Set<string>();
    await w.desk.run(inbox, { type: 'project.add', id: 'home', name: 'Home' });
    w.connect();
    const states = [''];
    const remember = (): void => {
      try { states.push(readFileSync(w.stateFile, 'utf8')); } catch { /* not written yet */ }
    };
    for (const s of steps) {
      remember();
      switch (s.do) {
        case 'edit': {
          const device = w[s.side];
          const id = `t${s.task}`;
          const known = (await device.state()).tasks.has(id);
          const title = `${s.side} ${++n}`;
          if (!known) {
            made.add(id);
            await device.run({ type: 'task.add', id, title, projectId: 'home' });
          } else if (s.what === 'title') await device.run({ type: 'task.update', id, fields: { title } });
          else if (s.what === 'priority') await device.run({ type: 'task.update', id, fields: { priority: (1 + (n % 4)) as 1 | 2 | 3 | 4 } });
          else if (s.what === 'move') await device.run({ type: 'task.move', id, projectId: n % 2 ? 'inbox' : 'home' });
          else await device.run({ type: `task.${s.what}`, id });
          break;
        }
        case 'outage': online = false; break;
        case 'online': online = true; break;
        case 'lose reply': lose = 'reply'; break;
        case 'lose request': lose = 'request'; break;
        case 'wait': if (online && !lose) await w.same(); break;
        case 'restart cloud':
          await w.cloud.stop();
          await w.cloud.start();
          w.devices();
          break;
        case 'restart link': await w.link.stop(); w.connect(); break;
        case 'restart pc': case 'crash':
          await w.link.stop();
          await w.pc.stop();
          // Worse than a crash can be: the notes are older than what was done.
          if (s.do === 'crash') {
            const old = states[Math.floor(states.length / 2)]!;
            if (old) writeFileSync(w.stateFile, old);
            else rmSync(w.stateFile, { force: true });
          }
          await w.pc.start();
          w.devices();
          w.connect();
          break;
      }
    }
    online = true;
    lose = null;
    w.link.wake();
    await w.same();
    const state = await w.phone.state();
    expect([...state.tasks.keys()].sort()).toEqual([...made].sort());
    expect(w.link.status()).toMatchObject({ refusedCount: 0, error: null });
    await w.link.stop();
    await w.pc.stop();
    await w.cloud.stop();
  }), { numRuns: Number(process.env.TODOER_RUNS ?? numRuns) });
});
