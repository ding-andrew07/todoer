import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { clockAt, postJson, push, start, tempFolder, titlePatch } from './helpers.ts';

const TOKEN = 'sample-token-for-tests-0123456789';

/** fetch does not let us set Host or send an unnormalized path. */
function raw(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8').on('data', (chunk: string) => (body += chunk)).on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', reject).end();
  });
}

/** Reads server-sent events until `count` have arrived. */
async function readEvents(res: Response, count: number, afterFirst: () => unknown): Promise<unknown[]> {
  const events: unknown[] = [];
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while (events.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
    const parts = text.split('\n\n');
    text = parts.pop()!;
    for (const part of parts) {
      if (!part.startsWith('data: ')) continue;
      events.push(JSON.parse(part.slice(6)));
      if (events.length === 1) await afterFirst();
    }
  }
  await reader.cancel();
  return events;
}

describe('API', () => {
  it('syncs, reports health and tells other clients at once', async () => {
    const server = await start();
    expect(await (await fetch(`${server.url}/api/health`)).json()).toEqual({ ok: true });
    const events = await fetch(`${server.url}/api/events`);
    expect(events.headers.get('content-type')).toBe('text/event-stream');
    const got = await readEvents(events, 2, async () => {
      const res = await postJson(`${server.url}/api/sync`, push(titlePatch('t', 'Over HTTP')));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ patches: [titlePatch('t', 'Over HTTP')], more: false });
    });
    expect(got).toEqual([{ cursor: 0 }, { cursor: server.sync(push()).cursor }]);
  });

  it('answers bad requests with a code', async () => {
    const { url } = await start();
    const sync = `${url}/api/sync`;
    const cases: [Promise<Response>, number, string][] = [
      [postJson(sync, '{'), 400, 'invalid_json'],
      [postJson(sync, 'null'), 400, 'invalid_request'],
      [postJson(sync, push(titlePatch('t', 'A', clockAt(Date.now() + 400_000)))), 400, 'clock_skew'],
      [postJson(sync, push({ type: 'x' })), 400, 'invalid_patch'],
      [postJson(sync, JSON.stringify('x'.repeat(1024 * 1024))), 413, 'too_large'],
      [fetch(sync, { method: 'POST', body: '{}' }), 415, 'unsupported_media_type'],
      [fetch(sync), 405, 'method_not_allowed'],
      [fetch(`${url}/api/nope`), 404, 'not_found'],
      [postJson(`${url}/api/login`, 'null'), 400, 'invalid_request'],
    ];
    for (const [pending, status, code] of cases) {
      const res = await pending;
      expect([res.status, (await res.json() as { error: string }).error]).toEqual([status, code]);
    }
    const body = JSON.stringify(push());
    expect((await postJson(sync, body.padEnd(1024 * 1024))).status).toBe(200);
  });

  it('closes with a stream open', async () => {
    const server = await start();
    const res = await fetch(`${server.url}/api/events`);
    const ended = res.text().catch(() => 'cut');
    await server.close();
    await ended;
    await expect(fetch(server.url)).rejects.toThrow();
  });
});

describe('Host and Origin', () => {
  it('only answers requests meant for this server', async () => {
    const { port, url } = await start({ allowedOrigins: ['http://localhost:5173'] });
    const get = async (headers: Record<string, string>, path = '/api/health'): Promise<number> => (await raw(port, path, headers)).status;
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, 'localhost:5173']) expect(await get({ Host: host })).toBe(200);
    for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', '127.0.0.1:1']) {
      expect(await get({ Host: host })).toBe(403);
      expect(await get({ Host: host }, '/')).toBe(403);
    }
    for (const origin of [url, `http://localhost:${port}`, 'http://localhost:5173']) expect(await get({ Origin: origin })).toBe(200);
    for (const origin of ['https://evil.example', 'null', '', `https://127.0.0.1:${port}`]) expect(await get({ Origin: origin })).toBe(403);
    expect(await get({ 'Sec-Fetch-Site': 'cross-site' })).toBe(403);
    expect(await get({ 'Sec-Fetch-Site': 'same-origin' })).toBe(200);
    const res = await postJson(`${url}/api/sync`, push(titlePatch('t', 'x')), { Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });
});

describe('auth', () => {
  it('needs a token to listen beyond this computer', async () => {
    for (const host of ['0.0.0.0', '::', 'localhost']) await expect(start({ host })).rejects.toThrow('token');
    await expect(start({ host: '0.0.0.0', token: '' })).rejects.toThrow('token');
    await expect(start({ host: '0.0.0.0', token: 'short' })).rejects.toThrow('16');
    await expect(start({ allowedOrigins: ['https://todo.example.com'] })).rejects.toThrow('token');
    // Behind a proxy on the same computer it is just as public.
    await expect(start({ allowedOrigins: ['https://todo.example.com'], token: 'short' })).rejects.toThrow('16');
    await expect(start({ allowedOrigins: ['todo.example.com'] })).rejects.toThrow('origin');
  });

  it('accepts the bearer token or the login cookie', async () => {
    let now = Date.now();
    const { url, port } = await start({ token: TOKEN, allowedOrigins: ['https://todo.example.com'], nowMs: () => now });
    const status = async (headers: Record<string, string>): Promise<number> => (await postJson(`${url}/api/sync`, push(), headers)).status;
    expect(await status({})).toBe(401);
    expect((await fetch(`${url}/api/events`)).status).toBe(401);
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
    expect(await status({ Authorization: `Bearer ${TOKEN}` })).toBe(200);
    expect(await status({ Authorization: `Bearer ${TOKEN}x` })).toBe(401);
    expect(await status({ Cookie: `todoer_session=${TOKEN}` })).toBe(401);

    const res = await postJson(`${url}/api/login`, { token: TOKEN });
    const header = res.headers.get('set-cookie')!;
    expect(header).toMatch(/; HttpOnly; SameSite=Strict$/);
    expect(header).not.toContain(TOKEN);
    const cookie = header.split(';')[0]!;
    expect(await status({ Cookie: `other=1; ${cookie}` })).toBe(200);
    expect(await status({ Cookie: cookie.replace('=', '=9') })).toBe(401);
    now += 401 * 86_400_000;
    expect(await status({ Cookie: cookie })).toBe(401);

    const remote = await new Promise<string>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port, path: '/api/login', method: 'POST',
        headers: { Host: 'todo.example.com', Origin: 'https://todo.example.com', 'Content-Type': 'application/json' },
      }, (r) => resolve(String(r.resume().headers['set-cookie'])));
      req.on('error', reject).end(JSON.stringify({ token: TOKEN }));
    });
    expect(remote).toMatch(/; Secure$/);
  });

  it('limits guesses at the login and through the bearer header, but not signed-in browsers', async () => {
    let now = Date.now();
    const { url } = await start({ token: TOKEN, nowMs: () => now });
    const login = (token: string): Promise<Response> => postJson(`${url}/api/login`, { token });
    const cookie = (await login(TOKEN)).headers.get('set-cookie')!.split(';')[0]!;
    for (let i = 0; i < 5; i++) expect((await login('wrong')).status).toBe(401);
    for (let i = 0; i < 5; i++) expect((await postJson(`${url}/api/sync`, push(), { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await login(TOKEN)).status).toBe(429);
    expect((await postJson(`${url}/api/sync`, push(), { Authorization: `Bearer ${TOKEN}` })).status).toBe(429);
    expect((await postJson(`${url}/api/sync`, push(), { Cookie: cookie })).status).toBe(200);
    now += 60_000;
    expect((await login(TOKEN)).status).toBe(200);
  });
});

describe('static files', () => {
  it('serves the app, falls back to index.html, and never leaves the folder', async () => {
    const folder = tempFolder();
    const staticDir = join(folder, 'dist');
    mkdirSync(join(staticDir, 'assets'), { recursive: true });
    writeFileSync(join(staticDir, 'index.html'), '<title>App</title>');
    writeFileSync(join(staticDir, 'assets', 'main-abc.js'), 'let a;');
    writeFileSync(join(staticDir, 'app.webmanifest'), '{}');
    writeFileSync(join(folder, 'secret.txt'), 'SECRET');
    mkdirSync(join(folder, 'dist-other'));
    writeFileSync(join(folder, 'dist-other', 'secret.txt'), 'SECRET');
    // The app has to load before signing in is possible.
    const { url, port } = await start({ staticDir, token: TOKEN });

    const index = await fetch(url);
    expect(await index.text()).toBe('<title>App</title>');
    expect(index.headers.get('cache-control')).toBe('no-cache');
    const csp = index.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('unsafe');
    const script = await fetch(`${url}/assets/main-abc.js?v=1`);
    expect(script.headers.get('content-type')).toContain('text/javascript');
    expect(script.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${url}/app.webmanifest`)).headers.get('content-type')).toContain('application/manifest+json');
    expect(await (await fetch(`${url}/project/abc`)).text()).toBe('<title>App</title>');
    expect((await fetch(`${url}/assets/gone.js`)).status).toBe(404);
    expect((await fetch(`${url}/index.html`, { method: 'HEAD' })).headers.get('content-length')).toBe('18');
    expect((await fetch(url, { method: 'POST' })).status).toBe(405);

    for (const path of [
      '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/..\\secret.txt', '/assets/../../secret.txt',
      '/%2e%2e/dist-other/secret.txt', '//secret.txt', '/C:/Windows/win.ini', '/index.html::$DATA', '/%00', '/%', '/a%00.txt',
    ]) {
      const res = await raw(port, path);
      expect(res.body, path).not.toContain('SECRET');
      expect([200, 404], path).toContain(res.status);
      if (res.status === 200) expect(res.body, path).toBe('<title>App</title>');
    }
  });
});

describe('command line', () => {
  it('starts from environment variables and never prints the token', async () => {
    const env = {
      ...process.env, TODOER_DB: join(tempFolder(), 'cli.sqlite'), TODOER_PORT: '0', TODOER_TOKEN: TOKEN,
      TODOER_STATIC_DIR: tempFolder(), TODOER_ALLOWED_ORIGINS: 'https://todo.example.com, http://localhost:5173',
    };
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/main.ts', import.meta.url))], { env });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d));
    child.stderr.on('data', (d: Buffer) => (out += d));
    try {
      await expect.poll(() => /http:\/\/127\.0\.0\.1:\d+/.exec(out)?.[0], { timeout: 10_000 }).toBeTruthy();
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(out)![0];
      expect(await (await fetch(`${url}/api/health`)).json()).toEqual({ ok: true });
      expect(out).not.toContain(TOKEN);
      if (process.platform !== 'win32') expect(statSync(env.TODOER_DB).mode & 0o777).toBe(0o600);
    } finally {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }, 20_000);
});
