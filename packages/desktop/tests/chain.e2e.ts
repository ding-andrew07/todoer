/**
 * The whole chain with its real parts: a server as in the cloud, with a password; the Windows app linked to it,
 * with its Markdown folder; and Chrome as a phone, with the installed app's service worker.
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyPatches, ClockSource, emptyState, execute, inboxId, locate } from '@todoer/core';
import type { Command, Patch, State } from '@todoer/core';
import { createServer } from '@todoer/server';
import type { TodoerServer } from '@todoer/server';
import { chromium, expect, test as base } from '@playwright/test';
import type { Browser, BrowserContext, ElectronApplication, Locator, Page } from '@playwright/test';
import { deliver, fakeSubscriptions, readMessage, shown, startPush, tapNotification } from '../../app/tests/e2e/push-browser.ts';
import type { FakePush } from '../../app/tests/e2e/push-browser.ts';
import type { DesktopApi } from '../src/desktop-api.ts';
import { launchApp } from './launch.ts';

const PASSWORD = 'an-invented-password';
/** News comes by itself; nothing here waits for a retry or a minute's check. */
const SOON = { timeout: 5000 };
type DesktopWindow = { todoerDesktop: DesktopApi };

/** One line per task that is there, so two sides can be compared at a glance. */
function summary(state: State): string[] {
  return [...state.tasks.values()].filter((t) => !t.deleted).map((t) => {
    const { projectId } = locate(state, t);
    return [t.title, state.projects.get(projectId)?.name, `p${t.priority}`, t.due?.date ?? '-', t.completedAt === null ? 'open' : 'done'].join(' | ');
  }).sort();
}

class Chain {
  readonly folder = mkdtempSync(join(tmpdir(), 'todoer-chain-'));
  readonly userData = join(this.folder, 'user');
  readonly dist = join(this.folder, 'dist');
  readonly markdown = join(this.folder, 'markdown');
  push!: FakePush;
  cloud!: TodoerServer;
  app!: ElectronApplication;
  pc!: Page;
  browser!: Browser;
  context!: BrowserContext;
  phone!: Page;
  /** How far the clock of the server is ahead, to have alerts due without waiting. */
  ahead = 0;
  readonly problems: string[] = [];
  /** Below the ports that Windows hands out, as something else could get such a one while the server is away. */
  private readonly port = 20_000 + Math.floor(Math.random() * 20_000);

  /** `imported` is what the PC has before it is connected. */
  async start(imported: Command[]): Promise<void> {
    cpSync(join(process.env.TODOER_DESKTOP_OUT!, 'dist/app'), this.dist, { recursive: true });
    this.push = await startPush();
    const local = await createServer({ dbPath: join(this.userData, 'todoer.sqlite'), host: '127.0.0.1', port: 0, token: 'only-for-filling-in' });
    const at = Date.now() - 3_600_000;
    let n = 0;
    const { patches } = execute(emptyState(), { type: 'batch', commands: imported }, {
      now: { date: today(), time: '08:00' }, nowIso: new Date(at).toISOString(), clock: new ClockSource('import', () => at), newId: () => `td-x${++n}`,
    });
    local.sync({ deviceId: 'import', cursor: 0, patches });
    await local.close();

    this.app = await launchApp(this.userData);
    this.pc = await this.app.firstWindow();
    await expect(this.pc.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();

    this.browser = await chromium.launch({ channel: 'chrome', headless: true });
    // Last, because on Windows programs started after it keep its port in use when it closes.
    await this.openCloud();
    this.context = await this.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'en-US' });
    await this.context.grantPermissions(['notifications'], { origin: this.cloud.url });
    await fakeSubscriptions(this.context, `${this.push.origin}/phone`);
    this.phone = await this.context.newPage();
    for (const [name, page] of [['pc', this.pc], ['phone', this.phone]] as const) {
      page.on('pageerror', (error) => this.problems.push(`${name}: ${String(error)}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) this.problems.push(`${name}: ${m.text()}`); });
    }
  }

  async openCloud(): Promise<void> {
    this.cloud = await createServer({
      dbPath: join(this.folder, 'cloud', 'cloud.sqlite'), host: '127.0.0.1', port: this.port, token: PASSWORD, staticDir: this.dist,
      push: true, pushTestOrigins: [this.push.origin], nowMs: () => Date.now() + this.ahead,
    });
  }

  async stop(): Promise<void> {
    await this.browser?.close();
    await this.app?.close();
    await this.cloud?.close();
    await this.push?.close();
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }

  async signInOnPhone(): Promise<void> {
    await this.phone.goto(`${this.cloud.url}/`);
    await this.phone.locator('input[type=password]').fill(PASSWORD);
    await this.phone.getByRole('button', { name: 'Sign in' }).tap();
    await expect(this.phone.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  }

  async connectPc(): Promise<void> {
    await this.pc.getByRole('button', { name: 'Settings' }).click();
    const settings = this.pc.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Server', exact: true }).click();
    await settings.getByLabel('Address').fill(this.cloud.url);
    await settings.getByLabel('Password').fill(PASSWORD);
    await settings.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(settings.getByRole('status')).toHaveText('Everything is synced.');
    await this.pc.keyboard.press('Escape');
  }

  async useMarkdown(): Promise<void> {
    await this.app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    }, this.folder);
    const { folder } = await this.pc.evaluate(() => (window as unknown as DesktopWindow).todoerDesktop.markdown.choose());
    Object.assign(this, { markdown: folder });
  }

  file(name: string): string {
    const path = join(this.markdown, name);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  }

  // ---------- What each side has ----------

  onCloud(): State {
    let state = emptyState();
    for (let cursor = 0, more = true; more;) {
      const page = this.cloud.sync({ deviceId: 'check', cursor, patches: [] });
      state = applyPatches(state, page.patches);
      ({ cursor, more } = page);
    }
    return state;
  }

  /** From the store of a page, so also what it shows without a connection. */
  async inPage(page: Page): Promise<State> {
    const patches = await page.evaluate(() => new Promise<unknown[]>((resolve, reject) => {
      const request = indexedDB.open('todoer');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const all = request.result.transaction('entities').objectStore('entities').getAll();
        all.onsuccess = () => { request.result.close(); resolve(all.result.flat()); };
      };
    })) as Patch[];
    return applyPatches(emptyState(), patches);
  }

  /** Waits until all sides show the same, and returns that. */
  async agreed(): Promise<{ tasks: string[]; state: State }> {
    await expect(async () => {
      const cloud = summary(this.onCloud());
      expect(summary(await this.inPage(this.phone))).toEqual(cloud);
      expect(summary(await this.inPage(this.pc))).toEqual(cloud);
      const waiting = await this.pc.evaluate(() => (window as unknown as DesktopWindow).todoerDesktop.server.status());
      expect(waiting).toMatchObject({ waiting: 0, error: null, refusedCount: 0 });
    }).toPass({ timeout: 30_000, intervals: [50, 100, 200] });
    const state = this.onCloud();
    return { tasks: summary(state), state };
  }
}

const today = (days = 0): string => {
  const at = new Date();
  at.setDate(at.getDate() + days);
  return [at.getFullYear(), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0')].join('-');
};

const test = base.extend<{ imported: Command[]; chain: Chain }>({
  imported: [[
    { type: 'project.add', id: 'td-inbox', name: 'Inbox', isInbox: true },
    { type: 'project.add', id: 'td-home', name: 'Household' },
    { type: 'project.add', id: 'td-cellar', name: 'Cellar' },
    { type: 'section.add', id: 'td-shelf', projectId: 'td-cellar', name: 'Shelf' },
    { type: 'task.add', id: 'td-1', title: 'Buy light bulbs', projectId: 'td-inbox' },
    { type: 'task.add', id: 'td-2', title: 'Water the plants', projectId: 'td-home', due: { date: today(), string: 'every 3 days', recurring: true } },
    { type: 'task.add', id: 'td-3', title: 'Mend the lamp', projectId: 'td-cellar', sectionId: 'td-shelf' },
    { type: 'task.add', id: 'td-4', title: 'Find a new bulb', parentId: 'td-3' },
    { type: 'task.add', id: 'td-5', title: 'Throw out old paint', projectId: 'td-cellar' },
  ], { option: true }],
  chain: async ({ imported }, use) => {
    const chain = new Chain();
    try {
      await chain.start(imported);
      await use(chain);
      expect(chain.problems).toEqual([]);
    } finally {
      await chain.stop();
    }
  },
});

const row = (page: Page, title: string): Locator => page.getByRole('main').locator('[data-task-id]').filter({ hasText: title }).first();

async function addOnPhone({ phone }: Chain, text: string): Promise<void> {
  await phone.getByRole('button', { name: 'Add task', exact: true }).tap();
  const sheet = phone.getByRole('dialog', { name: 'Add task' });
  await expect(sheet.getByLabel('Task name')).toBeFocused();
  await phone.keyboard.type(text);
  await sheet.getByRole('button', { name: 'Add task', exact: true }).tap();
  await phone.keyboard.press('Escape');
  await expect(phone.getByRole('dialog')).toHaveCount(0);
}

async function addOnPc({ pc }: Chain, text: string): Promise<void> {
  await pc.keyboard.press('q');
  const dialog = pc.getByRole('dialog', { name: 'Add task' });
  await expect(dialog.getByRole('textbox', { name: 'Task name' })).toBeFocused();
  await pc.keyboard.type(text);
  await pc.keyboard.press('Enter');
  await pc.keyboard.press('Escape');
  await expect(pc.getByRole('dialog')).toHaveCount(0);
}

async function phoneSettings({ phone }: Chain, tab: string): Promise<Locator> {
  await phone.getByRole('button', { name: 'Browse' }).tap();
  await phone.getByRole('dialog', { name: 'Browse' }).getByRole('button', { name: 'Settings' }).tap();
  const settings = phone.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: tab, exact: true }).tap();
  return settings;
}

const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => { window.location.hash = h; }, hash);

test('first connection, then an edit on any side reaches all the others', async ({ chain }) => {
  await chain.signInOnPhone();
  await addOnPhone(chain, 'Call Sam #Uncategorized');
  await expect.poll(() => inboxId(chain.onCloud())).toBe('inbox');
  await chain.connectPc();
  const { tasks, state } = await chain.agreed();
  expect(tasks).toEqual([
    'Buy light bulbs | Uncategorized | p4 | - | open', 'Call Sam | Uncategorized | p4 | - | open', 'Find a new bulb | Cellar | p4 | - | open',
    'Mend the lamp | Cellar | p4 | - | open', 'Throw out old paint | Cellar | p4 | - | open', `Water the plants | Household | p4 | ${today()} | open`,
  ]);
  expect([...state.projects.values()].filter((p) => p.isInbox && !p.deleted).map((p) => p.id)).toEqual(['td-inbox']);
  await chain.phone.evaluate(() => { location.hash = '#/inbox'; });
  await expect(row(chain.phone, 'Buy light bulbs')).toBeVisible();
  await expect(row(chain.phone, 'Call Sam')).toBeVisible();

  await chain.useMarkdown();
  await expect.poll(() => chain.file('Uncategorized.md'), SOON).toContain('Call Sam');
  await go(chain.pc, '#/inbox');
  await addOnPhone(chain, 'From the phone');
  await expect(row(chain.pc, 'From the phone')).toBeVisible(SOON);
  await expect.poll(() => chain.file('Uncategorized.md'), SOON).toContain('From the phone');
  await addOnPc(chain, 'From the desk');
  await expect(row(chain.phone, 'From the desk')).toBeVisible(SOON);
  await expect.poll(() => chain.file('Uncategorized.md'), SOON).toContain('From the desk');
  writeFileSync(join(chain.markdown, 'Uncategorized.md'), `${chain.file('Uncategorized.md').trimEnd()}\n- [ ] From the file (p1)\n`);
  await expect(row(chain.phone, 'From the file')).toBeVisible(SOON);
  await expect(row(chain.pc, 'From the file')).toBeVisible(SOON);
  await row(chain.phone, 'From the file').getByRole('checkbox').tap();
  await expect.poll(() => chain.file('Uncategorized.md'), SOON).not.toMatch(/- \[ \] From the file/);
  await chain.agreed();
});

test('offline everywhere with conflicting edits, then together again', async ({ chain }) => {
  const { phone, pc } = chain;
  await chain.signInOnPhone();
  await chain.connectPc();
  await chain.useMarkdown();
  await chain.agreed();
  await go(phone, '#/project/td-cellar');
  await expect(row(phone, 'Mend the lamp')).toBeVisible();
  await chain.cloud.close();

  // The phone finishes the plants, saves the lamp from the cellar and writes something down there.
  const move = async (title: string, to: string): Promise<void> => {
    await go(phone, '#/project/td-cellar');
    await row(phone, title).tap();
    const task = phone.getByRole('dialog', { name: title });
    await task.getByRole('button', { name: /^Project:/ }).tap();
    await phone.getByRole('option', { name: to }).first().tap();
    await expect(task.getByRole('button', { name: `Project: ${to}` })).toBeVisible();
    await task.getByRole('button', { name: 'Close' }).tap();
    await expect(phone.getByRole('dialog')).toHaveCount(0);
  };
  await move('Mend the lamp', 'Household');
  await addOnPhone(chain, 'Measure the shelf');
  await go(phone, '#/project/td-home');
  await row(phone, 'Water the plants').getByRole('checkbox').tap();
  await expect.poll(async () => (await chain.inPage(phone)).completions.size).toBe(1);

  // The PC does the same task, and deletes the cellar.
  await go(pc, '#/project/td-home');
  await row(pc, 'Water the plants').getByRole('checkbox').click();
  await expect.poll(async () => (await chain.inPage(pc)).completions.size).toBe(1);
  await go(pc, '#/project/td-cellar');
  await pc.getByRole('button', { name: 'Project menu' }).click();
  await pc.getByRole('menuitem', { name: 'Delete' }).click();
  await pc.getByRole('dialog', { name: 'Delete project?' }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(async () => (await chain.inPage(pc)).projects.get('td-cellar')?.deleted).toBe(true);
  // And a move after that, which the PC does not know of either.
  await move('Throw out old paint', 'Household');

  await chain.openCloud();
  const { tasks, state } = await chain.agreed();
  expect(tasks).toEqual([
    'Buy light bulbs | Uncategorized | p4 | - | open', 'Find a new bulb | Household | p4 | - | open', 'Measure the shelf | Uncategorized | p4 | - | open',
    'Mend the lamp | Household | p4 | - | open', 'Throw out old paint | Household | p4 | - | open',
    `Water the plants | Household | p4 | ${today(3)} | open`,
  ]);
  expect([...state.completions.values()].filter((c) => !c.deleted)).toHaveLength(1);
  await expect.poll(() => chain.file('Household.md')).toContain('Mend the lamp');
  expect(readdirSync(chain.markdown)).not.toContain('Cellar.md');
});

test('on the phone: an alert and its tap, opening without a connection, signing out with unsent changes', async ({ chain }) => {
  const { phone, push } = chain;
  await chain.signInOnPhone();
  await addOnPhone(chain, 'Call Sam tomorrow 9am');
  await (await phoneSettings(chain, 'Alerts')).getByRole('button', { name: 'Turn on alerts' }).tap();
  await expect(phone.getByRole('button', { name: 'Send a test' })).toBeVisible();
  await phone.goBack();
  await expect(phone.getByRole('dialog')).toHaveCount(0);

  // The task was made in the phone's own Inbox, which goes when the PC brings another one.
  await chain.connectPc();
  const { state } = await chain.agreed();
  const task = [...state.tasks.values()].find((t) => t.title === 'Call Sam')!;
  expect(state.projects.get(task.projectId)?.deleted).toBe(true);
  const at = new Date(`${today(1)}T08:30`).getTime();
  expect(push.bodies).toHaveLength(0);
  chain.ahead = at - Date.now() + 1000;
  await addOnPc(chain, 'Anything');
  await expect.poll(() => push.bodies.length).toBe(1);
  const message = await readMessage(phone, push.bodies[0]!);
  expect(JSON.parse(message)).toEqual({ type: 'alert', taskId: task.id, title: 'Call Sam', body: 'Today 9:00 AM', at });
  await deliver(phone, chain.cloud.url, message);
  await expect.poll(() => shown(phone)).toEqual([{ title: 'Call Sam', body: 'Today 9:00 AM', tag: `${task.id}@${at}` }]);
  await go(phone, '#/upcoming');
  await tapNotification(phone, `${task.id}@${at}`);
  await expect(phone.getByRole('dialog', { name: 'Call Sam' })).toBeVisible();
  await phone.goBack();
  await expect(phone).toHaveURL(/#\/upcoming$/);
  await expect(phone.getByRole('dialog')).toHaveCount(0);

  await chain.cloud.close();
  await phone.goto(`${chain.cloud.url}/#/inbox`);
  await phone.reload();
  await expect(row(phone, 'Buy light bulbs')).toBeVisible();
  await addOnPhone(chain, 'Only on the phone');
  const settings = await phoneSettings(chain, 'Sync');
  await settings.getByRole('button', { name: 'Sign out' }).tap();
  const ask = phone.getByRole('dialog', { name: 'Sign out and lose changes?' });
  await expect(ask).toContainText('1 change has not been uploaded');
  await ask.getByRole('button', { name: 'Cancel' }).tap();

  await chain.openCloud();
  await settings.getByRole('button', { name: 'Sign out' }).tap();
  await phone.getByRole('dialog', { name: 'Sign out?' }).getByRole('button', { name: 'Sign out' }).tap();
  await expect(phone.locator('input[type=password]')).toBeVisible();
  expect((await chain.inPage(phone)).tasks.size).toBe(0);
  expect((await chain.context.cookies()).map((c) => c.name)).toEqual([]);
  await expect.poll(async () => summary(await chain.inPage(chain.pc))).toContain('Only on the phone | Uncategorized | p4 | - | open');
  await phone.locator('input[type=password]').fill(PASSWORD);
  await phone.getByRole('button', { name: 'Sign in' }).tap();
  await chain.agreed();
});
