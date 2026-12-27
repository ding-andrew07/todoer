/** The installed web app: without a connection, new versions, alerts and signing out. */
import { cpSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test as base } from './helpers.ts';
import { deliver, fakeSubscriptions, readMessage, shown, startPush, tapNotification } from './push-browser.ts';
import type { FakePush } from './push-browser.ts';

/** A copy of the built app that a test can replace by a newer version. */
const test = base.extend<{ dist: string }>({
  dist: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'todoer-pwa-'));
    cpSync(process.env.TODOER_E2E_DIST!, dir, { recursive: true });
    await use(dir);
    rmSync(dir, { recursive: true, force: true });
  },
  serverOptions: async ({ dist }, use) => use({ staticDir: dist }),
});
test.use({ serviceWorkers: 'allow' });

const settle = (page: Page): Promise<unknown> => page.evaluate(async () => {
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done, { once: true }));
});

const edit = (file: string, change: (text: string) => string): void => writeFileSync(file, change(readFileSync(file, 'utf8')));

/** Puts a new version in the folder: other names under assets/, another sw.js, and a mark in the script. */
function release(dist: string, name: string): void {
  const assets = join(dist, 'assets');
  const old = readdirSync(assets).find((f) => /^index-.*\.js$/.test(f))!;
  renameSync(join(assets, old), join(assets, `index-${name}.js`));
  edit(join(assets, `index-${name}.js`), (js) => `document.documentElement.dataset.release = '${name}';\n${js}`);
  edit(join(dist, 'index.html'), (html) => html.replace(old, `index-${name}.js`));
  edit(join(dist, 'sw.js'), (js) => js.replace(old, `index-${name}.js`).replace(/(["'`])[0-9a-f]{16}\1/, `"${name}"`));
}

const lookForUpdate = (page: Page): Promise<unknown> => page.evaluate(async () => {
  const registration = (await navigator.serviceWorker.getRegistration())!;
  await registration.update().catch(() => {});
});
const waitingWorker = (page: Page): Promise<boolean> => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting));

/** What putting the phone away looks like to the page. */
const setHidden = (page: Page, hidden: boolean): Promise<void> => page.evaluate((state) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden ? 'hidden' : 'visible');

test('installable: manifest and icons', async ({ page, open, server }) => {
  await open();
  const cdp = await page.context().newCDPSession(page);
  const { url, errors } = await cdp.send('Page.getAppManifest');
  expect({ url, errors }).toEqual({ url: `${server.url}/manifest.webmanifest`, errors: [] });
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  expect(installabilityErrors.filter((e) => e.errorId !== 'in-incognito')).toEqual([]);
  const sizes = await page.evaluate(async () => {
    const { icons } = await (await fetch('/manifest.webmanifest')).json() as { icons: { src: string; sizes: string }[] };
    return Promise.all(icons.map(async ({ src, sizes: said }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}` === said;
    }));
  });
  expect(sizes).toEqual([true, true, true, true]);
});

test('opens and saves without a connection, and never keeps answers of the server', async ({ page, open, server }) => {
  await open('#/project/home');
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
  await settle(page);
  await expect.poll(() => page.evaluate(() => caches.keys())).toHaveLength(1);
  const cached = await page.evaluate(async () => {
    const [name] = await caches.keys();
    return (await (await caches.open(name!)).keys()).map((r) => new URL(r.url).pathname);
  });
  expect(cached).toContain('/index.html');
  expect(cached.filter((path) => path.startsWith('/api') || path === '/sw.js' || path.endsWith('.map'))).toEqual([]);

  await server.close();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Offline\./ })).toBeVisible();
  await page.keyboard.press('q');
  await page.keyboard.type('Written in a tunnel');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /^Offline\. 1 change waiting/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto(`${server.url}/#/inbox`);
  await page.reload();
  await expect(page.getByRole('main').getByText('Written in a tunnel')).toBeVisible();
  // An address without its own file still gets the app.
  await page.goto(`${server.url}/somewhere`);
  await expect(page.getByRole('main')).toBeVisible();
});

test('a new version waits until nothing is being typed, then takes over as a whole', async ({ page, open, dist }) => {
  await open('#/project/home');
  await settle(page);
  await page.keyboard.press('q');
  await page.keyboard.type('Half a thought');
  release(dist, 'second');
  await lookForUpdate(page);
  // The server compresses the large new script first.
  await expect.poll(() => waitingWorker(page), { timeout: 20_000 }).toBe(true);
  await setHidden(page, true);
  await setHidden(page, false);
  await expect(page.getByLabel('Task name')).toHaveValue('Half a thought');
  expect(await waitingWorker(page)).toBe(true);
  expect(await page.locator('html').getAttribute('data-release')).toBeNull();

  // The reload that a person does meanwhile still gets one version, not a mix.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
  expect(await page.locator('html').getAttribute('data-release')).toBeNull();

  await setHidden(page, true);
  await expect(page.locator('html')).toHaveAttribute('data-release', 'second');
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
  await settle(page);
  expect(await waitingWorker(page)).toBe(false);
});

test('a version that is only half on the server is left alone', async ({ page, open, dist, server }) => {
  await open('#/home');
  await settle(page);
  const before = await page.evaluate(() => caches.keys());
  // The new worker is there already, but its script is not.
  edit(join(dist, 'sw.js'), (js) => js.replace(/index-[\w-]+\.js/, 'index-missing.js').replace(/(["'`])[0-9a-f]{16}\1/, '"broken"'));
  await lookForUpdate(page);
  await expect.poll(() => page.evaluate(async () => {
    const r = (await navigator.serviceWorker.getRegistration())!;
    return [r.installing, r.waiting].every((w) => !w);
  })).toBe(true);
  await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(before);
  await server.close();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
});

test('the desktop app has no service worker', async ({ page, open }) => {
  await page.addInitScript(() => { (globalThis as { todoerDesktop?: unknown }).todoerDesktop = { startup: { get: async () => false } }; });
  await open();
  await page.waitForLoadState('load');
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});

// ---------- Alerts ----------

const alerting = test.extend<{ push: FakePush }>({
  push: async ({}, use) => {
    const push = await startPush();
    await use(push);
    await push.close();
  },
  serverOptions: async ({ dist, push }, use) => use({ staticDir: dist, push: true, pushTestOrigins: [push.origin] }),
  page: async ({ page, push }, use) => {
    await fakeSubscriptions(page, `${push.origin}/phone`);
    await use(page);
  },
});

const alertsPage = async (page: Page): Promise<ReturnType<Page['getByRole']>> => {
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Alerts' }).click();
  return dialog;
};

alerting('alerts: turn on, a real test message, off', async ({ page, open, server, push, context }) => {
  await context.grantPermissions(['notifications'], { origin: server.url });
  await open();
  const dialog = await alertsPage(page);
  await dialog.getByRole('button', { name: 'Turn on alerts' }).click();
  await dialog.getByRole('button', { name: 'Send a test' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Sent. It should appear in a moment.');

  const message = await readMessage(page, push.bodies.find((b) => b.length > 0)!);
  // Under load, headless Chrome now and then does not list a notification it has just shown. The tag keeps repeats at one.
  await expect(async () => {
    await deliver(page, server.url, message);
    await expect.poll(() => shown(page), { timeout: 2000 }).toMatchObject([{ title: 'Todoer', tag: 'test' }]);
  }).toPass({ timeout: 15_000 });

  await page.reload();
  await alertsPage(page);
  // Forgotten by the server, as after putting back a backup: asking for a test repairs that.
  await page.evaluate((endpoint) => fetch('/api/push/unsubscribe', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint }),
  }), `${push.origin}/phone`);
  await dialog.getByRole('button', { name: 'Send a test' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Sent. It should appear in a moment.');

  push.status = 500;
  await dialog.getByRole('button', { name: 'Send a test' }).click();
  await expect(dialog.getByRole('alert')).toContainText('message service does not answer');
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await expect(dialog.getByRole('button', { name: 'Turn on alerts' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('test.push'))).toBeNull();
});

alerting('alerts go on after signing in again, as when the password was changed', async ({ page, open, server, context }) => {
  await context.grantPermissions(['notifications'], { origin: server.url });
  await open();
  const dialog = await alertsPage(page);
  await dialog.getByRole('button', { name: 'Turn on alerts' }).click();
  await expect(dialog.getByRole('button', { name: 'Send a test' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.route('**/api/sync', (route) => route.fulfill({ status: 401, json: { error: 'unauthorized', message: 'no' } }));
  await page.route('**/api/login', (route) => route.fulfill({ json: { ok: true } }));
  await page.keyboard.press('q');
  await page.keyboard.type('Anything');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByLabel('Password').fill('the-new-password');
  await page.unroute('**/api/sync');
  const told = page.waitForRequest('**/api/push/subscribe');
  await page.getByRole('dialog', { name: 'Sign in' }).getByRole('button', { name: 'Sign in' }).click();
  await told;
});

alerting('an alert is shown once, and a click opens its task here', async ({ page, open, server, context }) => {
  await context.grantPermissions(['notifications'], { origin: server.url });
  await open('#/project/home');
  await settle(page);
  const alert = JSON.stringify({ type: 'alert', taskId: 'chapter4', title: 'Work through chapter 4', body: 'Today 10:00', at: 1_773_237_600_000 });
  await deliver(page, server.url, alert);
  await deliver(page, server.url, alert);
  await deliver(page, server.url, 'not json');
  await expect.poll(async () => (await shown(page)).map(({ title, tag }) => `${title} ${tag}`).sort()).toEqual([
    'Todoer todoer', 'Work through chapter 4 chapter4@1773237600000',
  ]);
  await tapNotification(page, 'chapter4@1773237600000');
  await expect(page).toHaveURL(/#\/task\/chapter4$/);
  await expect(page.getByRole('dialog').getByText('Work through chapter 4').first()).toBeVisible();
  await expect.poll(async () => (await shown(page)).length).toBe(1);
});

alerting('alerts: says what is in the way', async ({ page, open, server }) => {
  await page.addInitScript(() => {
    const said = (): NotificationPermission => (localStorage.getItem('test.permission') ?? 'denied') as NotificationPermission;
    Object.defineProperty(Notification, 'permission', { get: said });
    Notification.requestPermission = async () => said();
  });
  const say = (permission: string): Promise<void> => page.evaluate((p) => {
    localStorage.setItem('test.permission', p);
    window.dispatchEvent(new Event('focus'));
  }, permission);
  await open();
  const dialog = await alertsPage(page);
  await expect(dialog.getByRole('alert')).toHaveText('The browser does not allow messages from Todoer.');
  await say('default');
  const turnOn = dialog.getByRole('button', { name: 'Turn on alerts' });
  await turnOn.click();
  await expect(dialog.getByRole('alert')).toContainText('question was not answered with "Allow"');

  await say('granted');
  await page.evaluate(() => localStorage.setItem('test.pushFails', '1'));
  await turnOn.click();
  await expect(dialog.getByRole('alert')).toContainText('message service does not answer');
  await page.route('**/api/push/key', (route) => route.abort());
  await server.close();
  await turnOn.click();
  await expect(dialog.getByRole('alert')).toContainText('The server does not answer');
});

test('alerts: not on http, and not needed in the desktop app', async ({ page, open }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { value: false }));
  await open();
  const dialog = await alertsPage(page);
  await expect(dialog.getByRole('alert')).toContainText('begins with https');
  await page.addInitScript(() => { (globalThis as { todoerDesktop?: unknown }).todoerDesktop = { startup: { get: async () => false } }; });
  await page.reload();
  await alertsPage(page);
  await expect(dialog).toContainText('Todoer for Windows shows alerts by itself');
});

// ---------- Signing out ----------

test('signing out warns about what is not uploaded and empties every tab', async ({ page, open, server, context }) => {
  await open('#/project/home');
  const second = await context.newPage();
  await second.goto(`${server.url}/#/project/work`);
  await expect(second.getByRole('heading', { name: 'Work', level: 1 })).toBeVisible();
  await page.bringToFront();

  let accept = false;
  await page.route('**/api/sync', (route) => (accept ? route.continue() : route.abort()));
  await page.keyboard.press('q');
  await page.keyboard.type('Only here');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Sync', exact: true }).click();
  await settings.getByRole('button', { name: 'Sign out' }).click();
  const ask = page.getByRole('dialog', { name: 'Sign out and lose changes?' });
  await expect(ask).toContainText('1 change has not been uploaded and only exists on this device');
  await ask.getByRole('button', { name: 'Cancel' }).click();

  // Not possible without the server: the session would stay open.
  await page.route('**/api/logout', (route) => route.abort());
  await settings.getByRole('button', { name: 'Sign out' }).click();
  await ask.getByRole('button', { name: 'Sign out and lose them' }).click();
  await expect(page.getByText('Signing out needs a connection to the server')).toBeVisible();
  await page.unroute('**/api/logout');

  accept = true;
  await settings.getByRole('button', { name: 'Sign out' }).click();
  const calm = page.getByRole('dialog', { name: 'Sign out?' });
  await expect(calm).toContainText('They stay on the server');
  accept = false;
  await second.route('**/api/sync', (route) => route.abort());
  await calm.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/#\/home$/);
  await expect(second).toHaveURL(/#\/home$/);
  const left = (): Promise<number> => page.evaluate(() => new Promise<number>((resolve) => {
    const request = indexedDB.open('todoer');
    request.onsuccess = () => {
      const all = request.result.transaction('entities').objectStore('entities').getAll();
      // A new device starts with an Inbox of its own.
      all.onsuccess = () => { request.result.close(); resolve(all.result.filter((p: { type: string }) => p.type === 'task').length); };
    };
  }));
  await expect.poll(left).toBe(0);
  expect([...server.state().tasks.values()].some((t) => t.title === 'Only here')).toBe(true);
});
