/** What a server on the internet needs: compression, caching, logout, a proxy in front, and restoring backups. */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Patch } from '@todoer/core';
import { listBackups, restoreBackup } from '../src/restore.ts';
import type { TodoerServer } from '../src/index.ts';
import { fakePush } from './fake-push.ts';
import { atEnd, clockAt, postJson, push, start, tempFolder, titlePatch } from './helpers.ts';

const TOKEN = 'sample-token-for-tests-0123456789';
const DAY = 86_400_000;

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** fetch decompresses by itself and does not let us set every header. */
function ask(url: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const type = body === undefined ? {} : { 'Content-Type': 'application/json' };
    const req = request(url, { method, headers: { ...type, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject).end(body === undefined ? undefined : JSON.stringify(body));
  });
}

describe('compression', () => {
  it('compresses long sync replies as the client asks', async () => {
    const server = await start();
    server.sync(push(...Array.from({ length: 200 }, (_, i) => titlePatch(`t${i}`, `Water the plants ${i}`))));
    const sync = (accept?: string): Promise<Answer> =>
      ask(`${server.url}/api/sync`, accept === undefined ? {} : { 'Accept-Encoding': accept }, 'POST', push());
    const plain = await sync();
    expect(plain.headers['content-encoding']).toBeUndefined();
    for (const [accept, encoding, open] of [
      ['gzip, deflate, br, zstd', 'br', brotliDecompressSync], ['gzip', 'gzip', gunzipSync],
      ['br;q=0, gzip;q=0.5', 'gzip', gunzipSync], ['*', 'br', brotliDecompressSync],
    ] as const) {
      const { headers, body } = await sync(accept);
      expect([accept, headers['content-encoding'], headers.vary]).toEqual([accept, encoding, 'Accept-Encoding']);
      expect(body.length).toBeLessThan(plain.body.length / 4);
      expect(open(body)).toEqual(plain.body);
    }
    expect((await sync('identity, br;q=0')).headers['content-encoding']).toBeUndefined();
    expect((await ask(`${server.url}/api/health`, { 'Accept-Encoding': 'br' })).headers['content-encoding']).toBeUndefined();
  });

  it('does not hold back events', async () => {
    const { url } = await start();
    const events = await fetch(`${url}/api/events`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    expect(events.headers.get('content-encoding')).toBeNull();
    const reader = events.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('data: {"cursor":0}\n\n');
    await reader.cancel();
  });
});

describe('static files', () => {
  it('sends text compressed, and nothing at all when the browser has it', async () => {
    const staticDir = tempFolder();
    const script = `const a = ${JSON.stringify('todo '.repeat(1000))};`;
    mkdirSync(join(staticDir, 'assets'));
    writeFileSync(join(staticDir, 'index.html'), '<title>App</title>');
    writeFileSync(join(staticDir, 'sw.js'), script);
    writeFileSync(join(staticDir, 'assets', 'main-abc.js'), script);
    writeFileSync(join(staticDir, 'icon.png'), Buffer.alloc(5000));
    writeFileSync(join(staticDir, 'manifest.webmanifest'), '{}');
    const { url } = await start({ staticDir });
    const br = { 'Accept-Encoding': 'gzip, br' };

    const worker = await ask(`${url}/sw.js`, br);
    expect(worker.headers).toMatchObject({
      'cache-control': 'no-cache', 'content-encoding': 'br', vary: 'Accept-Encoding', 'content-type': 'text/javascript; charset=utf-8',
    });
    expect(brotliDecompressSync(worker.body).toString()).toBe(script);
    expect((await ask(`${url}/sw.js`)).body.toString()).toBe(script);
    const head = await ask(`${url}/sw.js`, br, 'HEAD');
    expect([head.body.length, head.headers['content-length']]).toEqual([0, String(worker.body.length)]);
    expect((await ask(`${url}/icon.png`, br)).headers['content-encoding']).toBeUndefined();

    for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/icon.png']) {
      const first = await ask(url + path, br);
      const etag = first.headers.etag!;
      expect(first.headers['cache-control'], path).toBe('no-cache');
      for (const known of [etag, etag.replace('W/', ''), `"other", ${etag}`, '*']) {
        const again = await ask(url + path, { ...br, 'If-None-Match': known });
        expect([again.status, again.body.length, again.headers.etag], path).toEqual([304, 0, etag]);
      }
      expect((await ask(url + path, { 'If-None-Match': '"other"' })).status).toBe(200);
    }
    const { etag } = worker.headers;
    writeFileSync(join(staticDir, 'sw.js'), script.replace('todo', 'done'));
    const changed = await ask(`${url}/sw.js`, { ...br, 'If-None-Match': etag! });
    expect(changed.status).toBe(200);
    expect(brotliDecompressSync(changed.body).toString()).toContain('done');
    expect((await ask(`${url}/assets/main-abc.js`)).headers['cache-control']).toContain('immutable');

    const csp = worker.headers['content-security-policy']!;
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
  });
});

describe('logout', () => {
  it('clears the cookie, also without a valid session', async () => {
    const { url } = await start({ token: TOKEN, allowedOrigins: ['https://todo.example.com'] });
    const here = await postJson(`${url}/api/logout`, {});
    expect(await here.json()).toEqual({ ok: true });
    expect(here.headers.get('set-cookie')).toBe('todoer_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');
    const there = await ask(`${url}/api/logout`, { Host: 'todo.example.com', Origin: 'https://todo.example.com' }, 'POST');
    expect(there.headers['set-cookie']![0]).toMatch(/Max-Age=0; .*; Secure$/);
    expect((await fetch(`${url}/api/logout`)).status).toBe(405);
    expect((await ask(`${url}/api/logout`, { Origin: 'https://evil.example' }, 'POST')).status).toBe(403);
  });
});

describe('sessions', () => {
  it('end when the password changes, as do subscriptions to alerts, but not at a restart', async () => {
    const dbPath = join(tempFolder(), 'todoer.sqlite');
    const fake = await fakePush();
    const phone = fake.browser('phone').subscription;
    const run = (token: string): Promise<TodoerServer> => start({ dbPath, token, push: true, pushTestOrigins: [fake.origin] });
    const test = async (url: string, headers: Record<string, string>): Promise<number> =>
      (await postJson(`${url}/api/push/test`, { endpoint: phone.endpoint }, headers)).status;

    let server = await run(TOKEN);
    const login = await postJson(`${server.url}/api/login`, { token: TOKEN });
    const session = { Cookie: login.headers.get('set-cookie')!.split(';')[0]! };
    await postJson(`${server.url}/api/push/subscribe`, { subscription: phone, timeZone: 'Europe/Paris', name: 'Phone' }, session);
    expect(await test(server.url, session)).toBe(200);
    await server.close();

    server = await run(TOKEN);
    expect(await test(server.url, session)).toBe(200);
    await server.close();

    const token = `${TOKEN}-new`;
    server = await run(token);
    expect(await test(server.url, session)).toBe(401);
    expect((await postJson(`${server.url}/api/sync`, push(), session)).status).toBe(401);
    // Whoever had the old password must not go on reading the titles of tasks.
    expect(await test(server.url, { Authorization: `Bearer ${token}` })).toBe(404);
    expect(fake.received).toHaveLength(2);
  });

  it('survive a cookie of the same name that a neighbouring domain has set', async () => {
    const { url } = await start({ token: TOKEN });
    const cookie = (await postJson(`${url}/api/login`, { token: TOKEN })).headers.get('set-cookie')!.split(';')[0]!;
    const status = async (Cookie: string): Promise<number> => (await postJson(`${url}/api/sync`, push(), { Cookie })).status;
    expect(await status(`todoer_session=x; ${cookie}`)).toBe(200);
    expect(await status(`${cookie}; todoer_session=x`)).toBe(200);
    expect(await status('todoer_session=x; todoer_session=')).toBe(401);
  });
});

describe('behind a proxy', () => {
  const guess = async (url: string, forwarded: string | undefined, token = 'wrong'): Promise<number> =>
    (await postJson(`${url}/api/login`, { token }, forwarded === undefined ? {} : { 'X-Forwarded-For': forwarded })).status;

  it('counts wrong tokens per address the proxy saw', async () => {
    const { url } = await start({ token: TOKEN, trustProxy: true });
    // What the client itself claims comes first and does not help it.
    for (let i = 0; i < 10; i++) expect(await guess(url, `198.51.100.${i}, 203.0.113.5`)).toBe(401);
    expect(await guess(url, '203.0.113.5', TOKEN)).toBe(429);
    expect(await guess(url, '::ffff:203.0.113.5', TOKEN)).toBe(429);
    expect(await guess(url, '203.0.113.5, 203.0.113.6', TOKEN)).toBe(200);

    // One IPv6 network counts as one, however it is written.
    for (let i = 0; i < 10; i++) expect(await guess(url, `2001:db8:0:7:${i}::1`)).toBe(401);
    expect(await guess(url, '2001:DB8::7:1:2:3:4', TOKEN)).toBe(429);
    expect(await guess(url, '2001:db8:0:8::1', TOKEN)).toBe(200);

    // Without a usable header, all count as the proxy.
    for (let i = 0; i < 10; i++) expect(await guess(url, i % 2 ? undefined : 'junk')).toBe(401);
    expect(await guess(url, undefined, TOKEN)).toBe(429);
  });

  it('ignores the header by default', async () => {
    const { url } = await start({ token: TOKEN });
    for (let i = 0; i < 10; i++) expect(await guess(url, `203.0.113.${i}`)).toBe(401);
    expect(await guess(url, '203.0.113.77', TOKEN)).toBe(429);
  });
});

describe('database id and restore', () => {
  const task = (id: string): Patch => titlePatch(id, id, clockAt(1));

  it('names the database in every reply, the same after a restart', async () => {
    const dbPath = join(tempFolder(), 'todoer.sqlite');
    const first = await start({ dbPath });
    const { db } = first.sync(push(task('a')));
    expect(db).toMatch(/^[\w-]{16}$/);
    expect(await (await postJson(`${first.url}/api/sync`, push())).json()).toMatchObject({ db });
    await first.close();
    const second = await start({ dbPath });
    expect(second.sync(push()).db).toBe(db);
    expect((await start()).sync(push()).db).not.toBe(db);
  });

  it('restores with a new id, keeps what was there, and refuses while the server runs', async () => {
    const folder = tempFolder();
    const dbPath = join(folder, 'todoer.sqlite');
    let now = Date.now();
    const day = async (id: string): Promise<string> => {
      const server = await start({ dbPath, push: true, nowMs: () => now });
      const { db } = server.sync(push(task(id)));
      await server.close();
      now += DAY;
      return db;
    };
    const db = await day('one');
    await day('two');
    await day('three');
    const backups = listBackups(dbPath);
    expect(backups).toHaveLength(3);
    const ids = (server: { sync: Awaited<ReturnType<typeof start>>['sync'] }): string[] => server.sync(push()).patches.map((p) => p.id);
    const keys = readdirSync(folder).filter((name) => name.includes('push')).sort();

    const running = await start({ dbPath, nowMs: () => now - DAY });
    expect(() => restoreBackup(dbPath, backups[1]!, now)).toThrow('Stop the server');
    expect(ids(running)).toEqual(['one', 'two', 'three']);
    await running.close();

    const kept = restoreBackup(dbPath, backups[1]!, now)!;
    expect(readdirSync(folder).sort()).toEqual(['backups', 'todoer.sqlite', ...keys].sort());
    const restored = await start({ dbPath, nowMs: () => now - DAY });
    expect(ids(restored)).toEqual(['one']);
    const other = restored.sync(push()).db;
    expect(other).not.toBe(db);
    await restored.close();

    // Back again, from the copy that was kept.
    restoreBackup(dbPath, kept, now + 1000);
    const back = await start({ dbPath, nowMs: () => now - DAY });
    expect(ids(back)).toEqual(['one', 'two', 'three']);
    expect([db, other]).not.toContain(back.sync(push()).db);
  });

  it('takes a backup that is read-only, and keeps the result to its owner', async () => {
    const folder = tempFolder();
    const dbPath = join(folder, 'todoer.sqlite');
    const first = await start({ dbPath });
    first.sync(push(task('one')));
    await first.close();
    const copy = join(folder, 'copy.sqlite');
    copyFileSync(dbPath, copy);
    chmodSync(copy, 0o444);
    atEnd(() => chmodSync(copy, 0o666));
    restoreBackup(dbPath, copy, Date.now());
    if (process.platform !== 'win32') expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    const restored = await start({ dbPath });
    restored.sync(push(task('two')));
    expect(restored.sync(push()).patches.map((p) => p.id)).toEqual(['one', 'two']);
  });

  it('replaces a broken database, but never with a broken backup', async () => {
    const folder = tempFolder();
    const dbPath = join(folder, 'todoer.sqlite');
    const server = await start({ dbPath });
    server.sync(push(task('one')));
    await server.close();
    copyFileSync(dbPath, join(folder, 'good.sqlite'));
    writeFileSync(join(folder, 'bad.sqlite'), 'not a database '.repeat(1000));
    expect(() => restoreBackup(dbPath, join(folder, 'bad.sqlite'), 0)).toThrow('not a good Todoer backup');
    expect(() => restoreBackup(dbPath, 'nope.sqlite', 0)).toThrow('no backup');
    expect(() => restoreBackup(dbPath, dbPath, 0)).toThrow('itself');
    writeFileSync(dbPath, 'broken '.repeat(1000));
    restoreBackup(dbPath, join(folder, 'good.sqlite'), Date.now());
    expect((await start({ dbPath })).sync(push()).patches).toEqual([task('one')]);
  });

  it('works from the command line', async () => {
    const dbPath = join(tempFolder(), 'todoer.sqlite');
    const command = (...args: string[]): { status: number | null; stdout: string; stderr: string } =>
      spawnSync(process.execPath, [fileURLToPath(new URL('../src/restore.ts', import.meta.url)), ...args], {
        encoding: 'utf8', env: { ...process.env, TODOER_DB: dbPath },
      });
    expect(command().stdout).toContain('No backups');
    await (await start({ dbPath })).close();
    const [name] = listBackups(dbPath);
    expect(command().stdout.trim()).toBe(name);
    const done = command(name!);
    expect([done.status, done.stderr]).toEqual([0, '']);
    expect(done.stdout).toContain('Start the server again');
    const failed = command('nope');
    expect([failed.status, failed.stderr.trim()]).toEqual([1, 'There is no backup nope']);
  }, 20_000);
});
