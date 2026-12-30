/** What a finger, the back button and the keyboard of a phone do. */
import type { CDPSession, Locator, Page } from '@playwright/test';
import { REMINDERS } from '../../src/features.ts';
import { expect, sampleSeed, test } from './helpers.ts';
import { smallTargets } from './touch-size.ts';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const row = (page: Page, id: string): Locator => page.getByRole('main').locator(`[data-task-id="${id}"]`).first();
const sheet = (page: Page, name: string | RegExp): Locator => page.getByRole('dialog', { name });
const bar = (page: Page): Locator => page.getByRole('navigation', { name: 'Main' });

/** Holds a finger on something without moving it, longer than a drag needs to begin. */
async function hold(page: Page, target: Locator): Promise<void> {
  const box = (await target.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.min(box.x + box.width / 2, 370), y: box.y + box.height / 2 }] });
  await expect(page.locator('[data-moving]').first()).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // dnd-kit swallows clicks for 50 ms after a drag. No person is that fast.
  await page.waitForTimeout(60);
}

test('holding a task opens its menu, and Select starts choosing several', async ({ page, open, server }) => {
  await open('#/project/home');
  await hold(page, row(page, 'knives'));
  await page.getByRole('menu').getByRole('menuitem', { name: 'Select' }).tap();
  const toolbar = page.getByRole('toolbar', { name: 'Selected tasks' });
  await expect(toolbar.getByRole('status')).toHaveText('1 selected');
  await row(page, 'oven').tap();
  await expect(toolbar.getByRole('status')).toHaveText('2 selected');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Holding one of them is about all of them.
  await hold(page, row(page, 'oven'));
  await page.getByRole('menu', { name: 'Menu for 2 tasks' }).getByRole('menuitemradio', { name: 'Tomorrow' }).tap();
  await expect.poll(() => ['knives', 'oven'].map((id) => server.state().tasks.get(id)?.due?.date.slice(0, 10))).toEqual(['2026-03-12', '2026-03-12']);
  await page.goBack();
  await expect(toolbar).toHaveCount(0);
  await expect(page).toHaveURL(/#\/project\/home$/);
});

test('the subtasks of a missed task open on Home, clear of its buttons', async ({ page, open, server }) => {
  server.run({ type: 'task.add', id: 'badge-photo', title: 'Take a photo', parentId: 'badge' });
  await open('#/home');
  await expect(row(page, 'badge').getByRole('button', { name: 'Pick a date' })).toBeVisible();
  await expect(row(page, 'badge').getByRole('button', { name: 'Subtasks of' })).toBeHidden();
  await row(page, 'badge').getByRole('button', { name: '0 of 1 subtasks done' }).tap();
  await expect(row(page, 'badge-photo')).toBeVisible();

  // Without such buttons the arrow is there, and stays when the task was touched.
  server.run({ type: 'task.add', id: 'ask', title: 'Ask when', parentId: 'dentist' });
  await row(page, 'dentist').getByRole('button', { name: '0 of 1 subtasks done' }).tap();
  await expect(row(page, 'ask')).toBeVisible();
  await expect(row(page, 'dentist').getByRole('button', { name: 'Subtasks of' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('holding works on calendar entries, day lists and cards too', async ({ page, open }) => {
  const menu = page.getByRole('menu');
  await open('#/upcoming');
  await hold(page, page.locator('[data-day="2026-03-10"] [data-task-id]').first());
  await expect(menu).toHaveAccessibleName('Menu for Chase unpaid invoice');
  await expect(menu.getByRole('menuitem', { name: 'Select' })).toHaveCount(0);
  await page.goBack();
  await expect(menu).toHaveCount(0);
  await page.getByText('List', { exact: true }).tap();
  await hold(page, page.getByRole('region', { name: 'Missed' }).locator('[data-task-id="oven"]'));
  await expect(menu.getByRole('menuitem', { name: 'Select' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await open('#/project/website');
  await hold(page, row(page, 'photos'));
  await expect(menu.getByRole('menuitem', { name: 'Select' })).toBeVisible();
});

test('a tab tapped while a closed sheet still leaves the history is followed', async ({ page, open }) => {
  await open('#/home');
  await page.getByRole('button', { name: 'Browse' }).tap();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(() => {
    const back = history.back.bind(history);
    history.back = () => {
      back();
      document.querySelector<HTMLElement>('nav[aria-label="Main"] a[href="#/upcoming"]')!.click();
    };
  });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  await page.waitForFunction(() => history.state?.guard !== true);
  await expect(page).toHaveURL(/#\/upcoming$/);
});

test('a reminder can be added from Home', async ({ page, open, server }) => {
  test.skip(!REMINDERS, 'Reminders are turned off');
  await open();
  await page.getByRole('region', { name: 'Reminders' }).getByRole('button', { name: 'Add reminder' }).tap();
  await page.keyboard.type('Insurance papers');
  await page.keyboard.press('Enter');
  await expect.poll(() => [...server.state().tasks.values()].find((t) => t.title === 'Insurance papers')?.reminder).toBe(true);
});

test('a finger that starts on a card scrolls the board', async ({ page, open }) => {
  await open('#/project/website');
  const box = (await row(page, 'photos').boundingBox())!;
  const board = page.locator('[data-board]');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number): Promise<unknown> =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: box.y + 20 }] });
  await touch('touchStart', 350);
  for (let x = 340; x >= 90; x -= 10) await touch('touchMove', x);
  await touch('touchEnd', 90);
  await expect.poll(() => board.evaluate((b) => b.scrollLeft)).toBeGreaterThan(150);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-moving], [data-swipe]')).toHaveCount(0);
});

// ---------- Back ----------

test('back closes one thing at a time and then leaves the screen', async ({ page, open }) => {
  await open('#/home');
  await bar(page).getByRole('link', { name: 'Calendar' }).tap();
  await expect(page).toHaveURL(/#\/upcoming$/);
  await page.getByRole('button', { name: 'Browse' }).tap();
  await expect(sheet(page, 'Browse')).toBeVisible();
  await page.goBack();
  await expect(sheet(page, 'Browse')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/upcoming$/);

  // Quick Add with text, its date sheet, and the question about the text.
  await page.getByRole('button', { name: 'Add task', exact: true }).tap();
  const add = sheet(page, 'Add task');
  await page.keyboard.type('Half a thought');
  await add.getByRole('button', { name: /^Date/ }).tap();
  await expect(sheet(page, 'Date')).toBeVisible();
  await page.goBack();
  await expect(sheet(page, 'Date')).toHaveCount(0);
  await expect(add).toBeVisible();
  await page.goBack();
  const ask = sheet(page, 'Discard unsaved changes?');
  await expect(ask).toBeVisible();
  await page.goBack();
  await expect(ask).toHaveCount(0);
  await expect(add).toBeVisible();
  await page.goBack();
  await ask.getByRole('button', { name: 'Discard' }).tap();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await expect.poll(() => page.evaluate(() => (history.state as { guard?: boolean } | null)?.guard ?? false)).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/#\/home$/);
});

test('back from a task, with a menu open, and from a screen picked in the drawer', async ({ page, open }) => {
  await open('#/project/home');
  await row(page, 'oven').tap();
  const task = sheet(page, 'Clean the oven');
  await task.getByRole('button', { name: 'More actions' }).first().tap();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(task).toBeVisible();
  await page.goBack();
  await expect(task).toHaveCount(0);
  await expect(page).toHaveURL(/#\/project\/home$/);

  await page.getByRole('button', { name: 'Browse' }).tap();
  await sheet(page, 'Browse').getByRole('link', { name: /^Spanish/ }).tap();
  await expect(page.getByRole('heading', { name: 'Spanish course', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A task found by search, closed by its own button.
  await page.getByRole('button', { name: 'Browse' }).tap();
  await sheet(page, 'Browse').getByRole('button', { name: 'Search' }).tap();
  await page.getByRole('searchbox').fill('oven');
  await page.getByRole('option', { name: /Clean the oven/ }).tap();
  await expect(page).toHaveURL(/#\/task\/oven$/);
  await task.getByRole('button', { name: 'Close' }).tap();
  await expect(page).toHaveURL(/#\/project\/home$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a task opened by link has its project behind it', async ({ page, open }) => {
  await open('#/task/oven');
  await expect(sheet(page, 'Clean the oven')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#\/project\/home$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
});

test('a reload with a sheet open leaves no dead step behind', async ({ page, open }) => {
  await open('#/home');
  await bar(page).getByRole('link', { name: 'Calendar' }).tap();
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Browse' }).tap();
  await expect(sheet(page, 'Browse')).toBeVisible();
  await page.reload();
  await expect.poll(() => page.evaluate(() => (history.state as { guard?: boolean } | null)?.guard ?? false)).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/#\/home$/);
});

// ---------- Keyboard, edges and sizes ----------

test('the keyboard does not cover Quick Add', async ({ page, open }) => {
  await open();
  await page.getByRole('button', { name: 'Add task', exact: true }).tap();
  const add = sheet(page, 'Add task');
  const bottom = async (): Promise<number> => {
    const box = (await add.boundingBox())!;
    return Math.round(box.y + box.height);
  };
  expect(await bottom()).toBe(844);
  // Browsers that lay the keyboard over the page.
  const cover = (height: number): Promise<void> => page.evaluate((h) => {
    Object.defineProperty(visualViewport!, 'height', { configurable: true, get: () => window.innerHeight - h });
    visualViewport!.dispatchEvent(new Event('resize'));
  }, height);
  await cover(320);
  await expect.poll(bottom).toBe(524);
  await add.getByRole('button', { name: /^Date/ }).tap();
  const date = (await sheet(page, 'Date').boundingBox())!;
  expect(Math.round(date.y + date.height)).toBe(524);
  expect(date.y).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Escape');
  await cover(0);
  await expect.poll(bottom).toBe(844);

  // Chrome makes the page smaller instead.
  await page.setViewportSize({ width: 360, height: 420 });
  await page.keyboard.type('Water the balcony plants tomorrow 9am p1 #Household');
  await expect.poll(bottom).toBe(420);
  await expect(add.getByRole('button', { name: 'Add task' })).toBeInViewport({ ratio: 1 });
  await expect(add.getByLabel('Task name')).toBeInViewport();
});

test('nothing lies under the camera or the bar for gestures', async ({ page, open }) => {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: 40, bottom: 30 } } as never);
  await open('#/home');
  const top = async (target: Locator): Promise<number> => (await target.boundingBox())!.y;
  const heading = page.getByRole('heading', { name: 'Home', level: 1 });
  expect(await top(heading)).toBeGreaterThanOrEqual(40);
  const link = (await bar(page).getByRole('link', { name: 'Home' }).boundingBox())!;
  expect(link.y + link.height).toBeLessThanOrEqual(844 - 30);
  await page.getByRole('button', { name: 'Browse' }).tap();
  const drawer = sheet(page, 'Browse');
  expect(await top(drawer.getByRole('button', { name: 'Search' }))).toBeGreaterThanOrEqual(40);
  const settings = (await drawer.getByRole('button', { name: 'Settings' }).boundingBox())!;
  expect(settings.y + settings.height).toBeLessThanOrEqual(844 - 30);
});

test('no empty bar on top, but the title once it has scrolled away', async ({ page, open }) => {
  await open('#/home');
  const heading = page.getByRole('heading', { name: 'Home', level: 1 });
  expect((await heading.boundingBox())!.y).toBeLessThan(30);
  const title = page.locator('header').first();
  await expect(title).toBeHidden();
  await page.getByRole('main').getByRole('listitem').last().scrollIntoViewIfNeeded();
  await expect(title).toBeVisible();
  await expect(title).toHaveText('Home');
});

for (const [width, height] of [[390, 844], [360, 740]] as const) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, seed: sampleSeed() });
    test('everything is large enough for a finger, and nothing is too wide', async ({ page, open, server }) => {
      const check = async (what: string): Promise<void> => {
        // What the bar at the bottom or the round button covers comes free by scrolling.
        await expect.poll(async () => (await smallTargets(page)), { message: what }).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), what).toBe(width);
      };
      const back = async (): Promise<void> => {
        const open = await page.locator('[role="dialog"], [role="menu"]').count();
        await page.keyboard.press('Escape');
        await expect(page.locator('[role="dialog"], [role="menu"]')).toHaveCount(open - 1);
        // A new address, unlike a link of the app, does not wait for the entry of the closed sheet to go.
        if (open === 1) await page.waitForFunction(() => history.state?.guard !== true);
      };
      await open('#/home');
      await check('home');
      await page.getByRole('button', { name: 'Add task', exact: true }).tap();
      await page.keyboard.type('Call Sam tomorrow 9am p1 #Work');
      await check('quick add');
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Delete');
      await back();
      await page.getByRole('button', { name: 'Browse' }).tap();
      await check('drawer');
      await page.getByRole('button', { name: 'Settings' }).tap();
      for (const tab of ['General', 'Goals', 'Alerts', 'Sync']) {
        await sheet(page, 'Settings').getByRole('button', { name: tab, exact: true }).tap();
        await check(`settings ${tab}`);
      }
      await back();
      await open('#/upcoming');
      await page.locator('[data-day="2026-03-11"]').tap();
      await expect(sheet(page, /March 11/)).toBeVisible();
      await check('day');
      await back();
      for (const layout of ['Week', 'List']) {
        await page.getByText(layout, { exact: true }).tap();
        await check(layout);
      }
      await open('#/project/work');
      await check('project');
      await row(page, 'dentist').tap();
      const task = sheet(page, 'Call the dentist');
      await check('task');
      await task.getByRole('button', { name: 'More actions' }).first().tap();
      await check('task menu');
      await back();
      for (const field of ['Date', 'Deadline', 'Alerts', 'Project']) {
        await task.getByRole('button', { name: new RegExp(`^${field}:`) }).tap();
        await expect(page.getByRole('dialog')).toHaveCount(2);
        await check(field);
        await back();
      }
      await back();
      await open('#/project/website');
      await check('board');
      await open('#/completed');
      await check('completed');
      server.run({ type: 'task.delete', id: 'dentist' });
      server.run({ type: 'batch', commands: [
        { type: 'section.update', id: 'kitchen', fields: { people: true } }, { type: 'task.update', id: 'oven', fields: { keepInTouch: 1 } },
        { type: 'contact.add', id: 'c1', personId: 'oven', date: '2026-01-01', kind: 'met' },
      ] });
      await open('#/deleted');
      await expect(page.getByRole('button', { name: 'Restore Call the dentist' })).toBeVisible();
      await check('deleted');
      await open('#/home');
      await expect(page.getByRole('region', { name: 'Time to reach out' })).toBeVisible();
      await check('home with people');
      await open('#/search');
      await page.getByRole('searchbox').fill('e');
      await check('search');
    });
  });
}
