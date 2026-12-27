import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { applyPatches, ClockSource, emptyState, execute } from '@todoer/core';
import type { State } from '@todoer/core';
import { createServer } from '@todoer/server';
import { _electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import type { DesktopApi } from '../src/desktop-api.ts';
import { launchApp } from './launch.ts';

let userData: string;
let app: ElectronApplication;
let page: Page;

async function launch(...more: string[]): Promise<void> {
  app = await launchApp(userData, ...more);
  if (!more.includes('--hidden')) page = await app.firstWindow();
}

async function addTask(text: string): Promise<void> {
  await page.keyboard.press('q');
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await expect(dialog.getByRole('textbox', { name: 'Task name' })).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
}

const heading = (name: string) => page.getByRole('heading', { name, level: 1 });

test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'todoer-desktop-user-'));
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('a task and the window survive a restart', async () => {
  await launch();
  await expect(heading('Home')).toBeVisible();
  await addTask('Water the plants today');
  await expect(page.getByText('Water the plants').first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const address = new URL(page.url()).origin;
  // Exactly as big as asked only up to the size of the screen, so read it back.
  const bounds = await app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    window!.setBounds({ x: 60, y: 50, width: 900, height: 640 });
    return window!.getBounds();
  });
  await app.close();

  await launch();
  await expect(heading('Home')).toBeVisible();
  await expect(page.getByText('Water the plants').first()).toBeVisible();
  expect(new URL(page.url()).origin).toBe(address);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds())).toEqual(bounds);
  await page.screenshot({ path: join(process.env.TODOER_DESKTOP_SHOT ?? userData, 'desktop.png') });
});

test('the page is locked in, and strangers are locked out', async () => {
  await launch();
  await expect(heading('Home')).toBeVisible();
  const origin = new URL(page.url()).origin;
  const { token } = JSON.parse(readFileSync(join(userData, 'desktop.json'), 'utf8')) as { token: string };

  expect(await page.evaluate(() => [typeof globalThis.process, typeof (globalThis as { require?: unknown }).require])).toEqual(['undefined', 'undefined']);
  expect(await app.evaluate(({ BrowserWindow }) => {
    // Exists, but is missing from Electron's types.
    const contents = BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences };
    const prefs = contents.getLastWebPreferences();
    return [prefs.sandbox, prefs.contextIsolation, prefs.nodeIntegration, prefs.webSecurity];
  })).toEqual([true, true, false, true]);

  // Another program on this computer needs the token.
  expect((await fetch(`${origin}/api/events`)).status).toBe(401);
  const withToken = await fetch(`${origin}/api/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{"deviceId":"x","cursor":0,"patches":[]}',
  });
  expect(withToken.status).toBe(200);
  expect(await page.evaluate(() => document.cookie)).toBe('');

  // Links leave through the browser; everything that is not a web or mail address goes nowhere.
  await page.evaluate(() => {
    window.open('https://example.com/a');
    window.open('file:///C:/Windows/System32/calc.exe');
    window.open('ms-settings:');
    window.location.href = 'https://example.com/b';
  });
  await expect.poll(() => app.evaluate(() => globalThis.opened)).toEqual(['https://example.com/a', 'https://example.com/b']);
  expect(new URL(page.url()).origin).toBe(origin);
  expect(app.windows()).toHaveLength(1);
  // Nothing is loaded from elsewhere, whatever the page asks for.
  expect(await app.evaluate(({ net }, url) => net.fetch(url).then(() => 'loaded', () => 'refused'), 'https://example.com/c')).toBe('refused');
});

test('closing hides the window, and a second start brings it back', async () => {
  await launch();
  await expect(heading('Home')).toBeVisible();
  const visible = (): Promise<boolean> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible());
  await expect.poll(visible).toBe(true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(visible).toBe(false);
  const second = await _electron.launch({ args: [join(process.env.TODOER_DESKTOP_OUT!, 'dist/main.mjs'), `--user-data-dir=${userData}`] }).catch(() => null);
  await second?.close().catch(() => {});
  await expect.poll(visible).toBe(true);
});

test('Markdown folder and alerts', async () => {
  await launch();
  await expect(heading('Home')).toBeVisible();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, userData);
  // The chosen folder has files in it already.
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const api = <T>(run: (markdown: DesktopApi['markdown']) => T): Promise<Awaited<T>> =>
    page.evaluate(`(${run})(window.todoerDesktop.markdown)`) as Promise<Awaited<T>>;
  expect(await api((m) => m.status())).toEqual({ folder: null, error: null, problems: [] });
  const status = await api((m) => m.choose());
  expect(status).toMatchObject({ folder: join(userData, 'Todoer'), error: null });

  const file = join(status.folder!, 'Uncategorized.md');
  await expect.poll(() => { try { return readFileSync(file, 'utf8'); } catch { return ''; } }).toContain('name: "Uncategorized"');
  const soon = new Date(Date.now() + 61_000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const at = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}T${pad(soon.getHours())}:${pad(soon.getMinutes())}`;
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n- [ ] Call the plumber (due: today) (alert: ${at})\n- [ ] Wrong (p9)\n`);
  await expect(page.getByText('Call the plumber').first()).toBeVisible();
  await expect.poll(async () => (await api((m) => m.status())).problems).toMatchObject([{ file: 'Uncategorized.md', message: '(p9) is not a priority; use p1 to p4' }]);

  await expect.poll(() => app.evaluate(() => globalThis.shown), { timeout: 70_000 }).toEqual([{ title: 'Call the plumber', body: 'Today' }]);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Markdown folder' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toContainText(status.folder!);
  await expect(settings).toContainText('(p9) is not a priority');
  if (process.env.TODOER_DESKTOP_SHOT) await page.screenshot({ path: join(process.env.TODOER_DESKTOP_SHOT, 'markdown.png') });
  await settings.getByRole('button', { name: 'Stop using it' }).click();
  await expect(settings).not.toContainText(status.folder!);
  expect(await api((m) => m.status())).toEqual({ folder: null, error: null, problems: [] });
});

test('syncs with a remote server, and starts with Windows when asked', async () => {
  const PASSWORD = 'an-invented-password';
  const db = join(userData, 'remote', 'cloud.sqlite');
  let cloud = await createServer({ dbPath: db, port: 0, host: '127.0.0.1', token: PASSWORD });
  const { port } = cloud;
  const address = `http://127.0.0.1:${port}`;
  let state: State = emptyState();
  const pull = (): State => (state = applyPatches(state, cloud.sync({ deviceId: 'phone', cursor: 0, patches: [] }).patches));
  const clock = new ClockSource('phone', Date.now);
  let n = 0;
  const addOnPhone = (title: string): void => {
    const result = execute(pull(), { type: 'batch', commands: [{ type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true }, { type: 'task.add', title, projectId: 'inbox' }] },
      { now: { date: '2026-03-11', time: '10:00' }, nowIso: new Date().toISOString(), clock, newId: () => `phone${++n}` });
    cloud.sync({ deviceId: 'phone', cursor: 0, patches: result.patches });
  };
  const onCloud = (): string[] => [...pull().tasks.values()].map((t) => t.title).sort();
  const openServerPage = async () => {
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Server', exact: true }).click();
    return settings;
  };
  const shot = async (name: string): Promise<void> => {
    if (process.env.TODOER_DESKTOP_SHOT) await page.screenshot({ path: join(process.env.TODOER_DESKTOP_SHOT, `${name}.png`) });
  };
  try {
    addOnPhone('From the phone');
    await launch();
    await expect(heading('Home')).toBeVisible();
    await addTask('From the desk');

    let settings = await openServerPage();
    const connect = settings.getByRole('button', { name: 'Connect', exact: true });
    await shot('server-form');
    const attempt = async (to: string, password: string): Promise<void> => {
      await settings.getByLabel('Address').fill(to);
      await settings.getByLabel('Password').fill(password);
      await connect.click();
    };
    await attempt('http://todo.example.com', PASSWORD);
    await expect(settings.getByRole('alert')).toHaveText('The address must start with https://');
    await attempt(new URL(page.url()).origin, PASSWORD);
    await expect(settings.getByRole('alert')).toHaveText('This is the address of the app on this computer');
    await attempt(address, 'a-wrong-password');
    await expect(settings.getByRole('alert')).toHaveText('The server does not accept the password.');
    expect(JSON.parse(readFileSync(join(userData, 'desktop.json'), 'utf8'))).toMatchObject({ server: null });

    // A server that sends us on gets no second request out of us.
    let asked = 0;
    const other = createHttpServer((_req, res) => {
      asked++;
      res.writeHead(307, { Location: `${address}/api/sync` }).end();
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    await attempt(`127.0.0.1:${(other.address() as AddressInfo).port}`, PASSWORD);
    await expect(settings.getByRole('alert')).toContainText('sends us on to another address');
    other.close();
    expect(asked).toBe(1);

    await attempt(address, PASSWORD);
    await expect(settings.getByRole('status')).toHaveText('Everything is synced.');
    await shot('server-connected');
    await expect.poll(onCloud).toEqual(['From the desk', 'From the phone']);
    // Not on disk, not in the page.
    for (const file of ['desktop.json', 'remote.json']) expect(readFileSync(join(userData, file), 'utf8')).not.toContain(PASSWORD);
    expect(JSON.stringify(await page.evaluate(() => (window as unknown as { todoerDesktop: DesktopApi }).todoerDesktop.server.status()))).not.toContain(PASSWORD);
    expect(await settings.innerHTML()).not.toContain(PASSWORD);

    await settings.getByRole('button', { name: 'General' }).click();
    const startup = settings.getByLabel('Start with Windows');
    await expect(startup).not.toBeChecked();
    await startup.check();
    expect(await app.evaluate(() => globalThis.startup)).toEqual([{ openAtLogin: true, args: expect.arrayContaining(['--hidden']) }]);
    await startup.uncheck();
    await expect(startup).not.toBeChecked();
    await app.close();

    // Started by Windows: no window, but in sync.
    addOnPhone('While it was closed');
    await launch('--hidden');
    const localTitles = async (): Promise<string[]> => {
      const { token, port: local } = JSON.parse(readFileSync(join(userData, 'desktop.json'), 'utf8')) as { token: string; port: number };
      const response = await fetch(`http://127.0.0.1:${local}/api/sync`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{"deviceId":"x","cursor":0,"patches":[]}',
      });
      return ((await response.json()) as { patches: { fields: { title?: string } }[] }).patches.flatMap((p) => p.fields.title ?? []).sort();
    };
    await expect.poll(localTitles).toEqual(['From the desk', 'From the phone', 'While it was closed']);
    expect(app.windows()).toHaveLength(0);
    await app.close();

    // The server is away for a while.
    await cloud.close();
    await launch();
    await expect(heading('Home')).toBeVisible();
    await addTask('Made offline');
    settings = await openServerPage();
    await expect(settings.getByRole('status')).toContainText('waiting');
    await expect(settings.getByRole('alert')).toContainText('does not answer');
    await shot('server-offline');
    cloud = await createServer({ dbPath: db, port, host: '127.0.0.1', token: PASSWORD });
    await settings.getByRole('button', { name: 'Sync now' }).click();
    await expect(settings.getByRole('status')).toHaveText('Everything is synced.');
    expect(onCloud()).toContain('Made offline');

    await settings.getByRole('button', { name: 'Disconnect' }).click();
    await expect(settings.getByLabel('Password')).toHaveValue('');
    expect(JSON.parse(readFileSync(join(userData, 'desktop.json'), 'utf8'))).toMatchObject({ server: null });
  } finally {
    await cloud.close();
  }
});
