/**
 * Opens every screen, menu, dialog and picker at several sizes and checks what can be measured: nothing leaves
 * the screen, text is readable, and no text is cut off without an ellipsis. To look at them yourself:
 *   TODOER_SHOTS=<folder> npx playwright test visual
 */
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { emptySeed, expect, test } from './helpers.ts';

interface Look {
  name: string;
  width: number;
  height: number;
  theme: 'dark' | 'light';
  phone?: boolean;
  /** Left out: every scene. */
  only?: string[];
}

const LOOKS: Look[] = [
  { name: 'dark', width: 1280, height: 746, theme: 'dark' },
  { name: 'light', width: 1280, height: 746, theme: 'light' },
  { name: 'large', width: 1920, height: 1080, theme: 'dark' },
  { name: 'phone', width: 390, height: 844, theme: 'dark', phone: true },
  { name: 'phone-light', width: 390, height: 844, theme: 'light', phone: true },
  { name: 'phone-small', width: 360, height: 740, theme: 'dark', phone: true, only: ['home', 'project-selection', 'board', 'upcoming-month', 'upcoming-day', 'quick-add-filled', 'menu-task', 'picker-date', 'task', 'drawer', 'settings-alerts', 'refused'] },
];

interface Scene {
  hash?: string;
  /** Runs before the app opens. */
  before?: (page: Page) => Promise<unknown>;
  act?: (page: Page) => Promise<unknown>;
  /** Without tasks and projects. */
  empty?: boolean;
  /** Left out: both. */
  on?: 'desktop' | 'phone';
}

const row = (page: Page, id: string): Locator => page.locator(`[data-task-id="${id}"]`).first();
const button = (page: Page, name: string | RegExp): Locator => page.getByRole('button', { name }).first();
const main = (page: Page): Locator => page.getByRole('main');
const keys = async (page: Page, ...list: string[]): Promise<void> => {
  for (const key of list) await page.keyboard.press(key);
};
const quickAdd = async (page: Page, text: string): Promise<void> => {
  await keys(page, 'q');
  await page.keyboard.type(text);
};
const chip = (page: Page, name: string): Locator => page.locator(`[data-chip="${name}"] button`).first();
const select = async (page: Page, ...ids: string[]): Promise<void> => {
  for (const id of ids) await row(page, id).click({ modifiers: ['ControlOrMeta'] });
};
const settings = async (page: Page, tab?: string): Promise<void> => {
  if (page.viewportSize()!.width < 640) await button(page, 'Browse').click();
  await button(page, 'Settings').click();
  if (tab) await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: tab }).click();
};
const permission = (value: string) => (page: Page): Promise<unknown> =>
  page.addInitScript((p) => Object.defineProperty(Notification, 'permission', { get: () => p }), value);
/** The server takes everything but one change. */
const refuse = async (page: Page): Promise<void> => {
  await page.route('**/api/sync', async (route) => {
    const { patches } = route.request().postDataJSON() as { patches: { fields: object }[] };
    const index = patches.findIndex((p) => 'title' in p.fields);
    if (index < 0) return route.continue();
    return route.fulfill({ status: 400, json: { error: 'invalid_patch', message: 'no', index } });
  });
  await quickAdd(page, 'Read the whole contract');
  await keys(page, 'Enter', 'Escape');
  await expect(page.getByText('The server did not accept a change')).toBeVisible();
};
/** Picks a row or card up and holds it over another. */
const drag = async (page: Page, id: string, over: string): Promise<void> => {
  const [from, to] = [await row(page, id).boundingBox(), await row(page, over).boundingBox()];
  await page.mouse.move(from!.x + 100, from!.y + 15);
  await page.mouse.down();
  await page.mouse.move(to!.x + 90, to!.y + 5, { steps: 8 });
  await page.mouse.move(to!.x + 100, to!.y + 8, { steps: 4 });
};
const sidebarMenu = async (page: Page): Promise<void> => {
  await page.getByRole('region', { name: 'Projects' }).getByRole('link', { name: /^Household/ }).click({ button: 'right' });
};

const SCENES: Record<string, Scene> = {
  'home': {},
  'home-empty': { empty: true },
  'home-scrolled': { act: (page) => page.locator('main [class*=scroller]').evaluate((e) => e.scrollTo(0, 400)) },
  'home-missed-hover': { act: (page) => row(page, 'oven').hover(), on: 'desktop' },
  'inbox': { hash: '#/inbox' },
  'inbox-empty': { hash: '#/inbox', empty: true },
  'project': { hash: '#/project/work' },
  'project-bottom': { hash: '#/project/work', act: (page) => page.locator('main [class*=scroller]').evaluate((e) => e.scrollTo(0, 9999)) },
  'project-row-hover': { hash: '#/project/work', act: (page) => row(page, 'review').hover(), on: 'desktop' },
  'project-row-focus': { hash: '#/project/work', act: (page) => keys(page, 'j', 'j'), on: 'desktop' },
  'project-completed': { hash: '#/project/study' },
  'project-selection': { hash: '#/project/work', act: (page) => select(page, 'expenses', 'dentist', 'review') },
  'project-inline-add': { hash: '#/project/home', act: (page) => main(page).getByRole('button', { name: 'Add task' }).first().click(), on: 'desktop' },
  'project-inline-edit': { hash: '#/project/work', act: (page) => row(page, 'review').hover().then(() => keys(page, 'Control+e')), on: 'desktop' },
  'project-sidebar-closed': { hash: '#/project/work', act: (page) => keys(page, 'm'), on: 'desktop' },
  'project-drag': { hash: '#/project/work', act: (page) => drag(page, 'badge', 'dentist'), on: 'desktop' },
  'project-archived': { hash: '#/project/old' },
  'project-unknown': { hash: '#/project/nowhere' },
  'project-add-section': { hash: '#/project/work', act: (page) => keys(page, 's') },
  'board': { hash: '#/project/website' },
  'board-card-hover': { hash: '#/project/website', act: (page) => row(page, 'photos').hover(), on: 'desktop' },
  'board-drag': { hash: '#/project/website', act: (page) => drag(page, 'photos', 'redirects'), on: 'desktop' },
  'board-nest': { hash: '#/project/website', act: async (page) => { await drag(page, 'photos', 'redirects'); const box = (await row(page, 'redirects').boundingBox())!; await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 3 }); await expect(row(page, 'redirects')).toHaveAttribute('data-task-over'); }, on: 'desktop' },
  'board-end': { hash: '#/project/website', act: (page) => button(page, 'Add section').scrollIntoViewIfNeeded() },
  'project-calendar': { hash: '#/project/trip' },
  'upcoming-month': { hash: '#/upcoming' },
  'upcoming-day': { hash: '#/upcoming', act: (page) => page.locator('main').getByRole('button', { name: /^\d+ more/ }).first().click() },
  'upcoming-week': { hash: '#/upcoming', act: (page) => page.getByText('Week', { exact: true }).click() },
  'upcoming-week-drag': {
    hash: '#/upcoming', on: 'desktop',
    act: async (page) => {
      await page.getByText('Week', { exact: true }).click();
      await row(page, 'tomatoes').hover();
      await page.mouse.down();
      const to = (await page.locator('[data-hours="2026-03-12"]').boundingBox())!;
      await page.mouse.move(to.x + 60, to.y + 8.3 * 48, { steps: 6 });
    },
  },
  'upcoming-list': { hash: '#/upcoming', act: (page) => page.getByText('List', { exact: true }).click() },
  'completed': { hash: '#/completed' },
  'deleted': {
    hash: '#/project/work', on: 'desktop',
    act: async (page) => {
      for (const id of ['review', 'badge']) {
        await row(page, id).hover();
        await keys(page, 'Shift+Delete');
        await expect(row(page, id)).toHaveCount(0);
      }
      await page.getByRole('link', { name: 'Recently deleted' }).click();
    },
  },
  'deleted-empty': { hash: '#/deleted', empty: true },
  'completed-empty': { hash: '#/completed', empty: true },
  'sign-in': { before: (page) => page.route('**/api/sync', (route) => route.fulfill({ status: 401, json: {} })) },
  'offline': {
    hash: '#/project/work', on: 'desktop',
    act: async (page) => {
      await expect(row(page, 'badge')).toBeVisible();
      await page.route('**/api/**', (route) => route.abort());
      await page.getByRole('checkbox', { name: 'Complete Renew building badge' }).click();
      await expect(button(page, /^Offline/)).toBeVisible();
    },
  },
  'quick-add-lines': {
    act: async (page) => {
      await button(page, 'Add task').first().click();
      await page.getByRole('textbox', { name: 'Task name' }).fill('eggs\nmilk\nbread');
      await expect(page.getByRole('dialog', { name: 'Add 3 tasks?' })).toBeVisible();
    },
  },
  'picker-alerts-deadline': {
    on: 'desktop',
    act: async (page) => {
      await quickAdd(page, 'Pay the tax {mar 20} !1 day before deadline');
      await button(page, /^Alert: 1 day before deadline/).click();
    },
  },
  'search-screen': { hash: '#/search' },

  'menu-task': { hash: '#/project/work', act: (page) => row(page, 'expenses').click({ button: 'right' }) },
  'menu-task-low': { hash: '#/inbox', act: (page) => row(page, 'bulbs').click({ button: 'right', position: { x: 300, y: 20 } }) },
  'menu-selection': { hash: '#/project/work', act: async (page) => { await select(page, 'expenses', 'dentist'); await row(page, 'dentist').click({ button: 'right' }); } },
  'menu-section': { hash: '#/project/work', act: (page) => button(page, 'Menu for Meetings').click() },
  'menu-project': { hash: '#/project/work', act: (page) => button(page, 'Project menu').click() },
  'menu-sidebar': { act: sidebarMenu, on: 'desktop' },
  'menu-display': { hash: '#/project/work', act: (page) => button(page, 'Display').click() },
  'menu-priority': { hash: '#/project/work', act: async (page) => { await row(page, 'expenses').hover(); await keys(page, 'y'); }, on: 'desktop' },

  'quick-add': { act: (page) => keys(page, 'q') },
  'quick-add-filled': { act: (page) => quickAdd(page, 'Call the plumber tomorrow at 5pm p1 #Work !10 min {friday} about the kitchen sink and the bath') },
  'quick-add-names': { act: (page) => quickAdd(page, 'Buy soil #') },
  'quick-add-more': { act: async (page) => { await keys(page, 'q'); await page.getByRole('dialog', { name: 'Add task' }).getByRole('button', { name: 'More' }).click(); } },
  'quick-add-project': { act: async (page) => { await keys(page, 'q'); await chip(page, 'project').click(); } },
  'quick-add-discard': { act: async (page) => { await quickAdd(page, 'Something'); await keys(page, 'Escape'); } },
  'picker-date': { act: async (page) => { await quickAdd(page, 'Call friday'); await chip(page, 'date').click(); } },
  'picker-date-repeating': { hash: '#/project/home', act: async (page) => { await row(page, 'plants').hover(); await keys(page, 't'); }, on: 'desktop' },
  'picker-time': { act: async (page) => { await quickAdd(page, 'Call friday'); await chip(page, 'date').click(); await button(page, 'Time').click(); } },
  'picker-repeat': { act: async (page) => { await quickAdd(page, 'Call friday'); await chip(page, 'date').click(); await button(page, 'Repeat').click(); } },
  'picker-alerts': { act: async (page) => { await quickAdd(page, 'Call friday 3pm'); await chip(page, 'alert').click(); } },
  'picker-deadline': { hash: '#/project/work', act: async (page) => { await row(page, 'dentist').hover(); await keys(page, 'd'); await keys(page, 't'); }, on: 'desktop' },
  'picker-move': { hash: '#/project/work', act: async (page) => { await row(page, 'dentist').hover(); await keys(page, 'v'); }, on: 'desktop' },

  'task': { hash: '#/task/review' },
  'task-plain': { hash: '#/task/gift' },
  'task-long': { hash: '#/task/long' },
  'task-bottom': { hash: '#/task/dentist', act: (page) => page.getByRole('dialog').getByRole('button', { name: /^Alerts/ }).scrollIntoViewIfNeeded(), on: 'phone' },
  'task-edit': { hash: '#/task/gift', act: async (page) => { await row(page, 'gift').waitFor({ state: 'attached' }); await page.getByRole('dialog').getByRole('textbox').first().click(); } },
  'task-menu': { hash: '#/task/review', act: (page) => page.getByRole('dialog').getByRole('button', { name: /^More/ }).first().click() },
  'task-missing': { hash: '#/task/nowhere' },

  'search': { hash: '#/project/work', act: async (page) => { await page.goto(`${page.url().split('#')[0]}#/project/home`); await expect(main(page).getByText('Sharpen the knives')).toBeVisible(); await keys(page, 'Control+k'); } },
  'search-results': { act: async (page) => { await keys(page, 'Control+k'); await page.keyboard.type('re'); } },
  'search-nothing': { act: async (page) => { await keys(page, 'Control+k'); await page.keyboard.type('zebra'); } },
  'search-projects': { act: (page) => keys(page, 'g', 'p') },
  'project-new': { act: (page) => keys(page, 'Alt+p') },
  'project-edit': { hash: '#/project/work', act: async (page) => { await button(page, 'Project menu').click(); await page.getByRole('menuitem', { name: 'Edit' }).click(); } },
  'project-delete': { hash: '#/project/work', act: async (page) => { await button(page, 'Project menu').click(); await page.getByRole('menuitem', { name: 'Delete' }).click(); } },
  'projects-archived': { act: async (page) => { if (page.viewportSize()!.width < 640) await button(page, 'Browse').click(); await button(page, 'Archived projects').click(); } },
  'settings-general': { act: (page) => settings(page) },
  'settings-goals': { act: (page) => settings(page, 'Goals') },
  'settings-sync': { act: (page) => settings(page, 'Sync') },
  'settings-alerts': { act: (page) => settings(page, 'Alerts') },
  'settings-alerts-on': {
    before: async (page) => {
      await permission('granted')(page);
      await page.addInitScript(() => localStorage.setItem('todoer.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('todoer.settings')!), alerts: true })));
    },
    act: (page) => settings(page, 'Alerts'),
  },
  'settings-alerts-blocked': { before: permission('denied'), act: (page) => settings(page, 'Alerts') },
  'settings-alerts-insecure': { before: (page) => page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { value: false })), act: (page) => settings(page, 'Alerts') },
  'sign-out': { act: async (page) => { await settings(page, 'Sync'); await button(page, 'Sign out').click(); await expect(page.getByRole('dialog', { name: 'Sign out?' })).toBeVisible(); } },
  'sign-out-losing': { act: async (page) => { await refuse(page); await settings(page, 'Sync'); await button(page, 'Sign out').click(); await expect(page.getByRole('dialog', { name: /lose changes/ })).toBeVisible(); } },
  'refused': { act: async (page) => { await refuse(page); await button(page, 'Show').click(); } },
  'refused-notice': { act: async (page) => { await refuse(page); for (let i = 0; i < 2; i++) await page.getByRole('status', { name: 'Notifications' }).getByRole('button', { name: 'Close' }).first().click(); } },
  'shortcuts': { act: (page) => keys(page, '?') },
  'home-upcoming': { act: (page) => button(page, 'Show 5').click() },
  'toast': { hash: '#/project/work', act: (page) => page.getByRole('checkbox', { name: 'Complete Call the dentist' }).click() },
  'sidebar-hover': { act: (page) => page.getByRole('link', { name: /^Spanish/ }).hover(), on: 'desktop' },
  'tooltip': { act: (page) => button(page, 'Close sidebar').hover(), on: 'desktop' },
  'drawer': { act: (page) => button(page, 'Browse').click(), on: 'phone' },
};

for (const look of LOOKS) {
  test.describe(look.name, () => {
    test.use({ viewport: { width: look.width, height: look.height }, hasTouch: look.phone ?? false, isMobile: look.phone ?? false });
    for (const [name, scene] of Object.entries(SCENES)) {
      if (scene.on && (scene.on === 'phone') !== (look.phone ?? false)) continue;
      if (look.only && !look.only.includes(name)) continue;
      const { hash = '#/home', before, act, empty } = scene;
      test.describe(() => {
        if (empty) test.use({ seed: emptySeed() });
        test(name, async ({ page, open }) => {
          await page.addInitScript((theme) => localStorage.setItem('todoer.settings', JSON.stringify({ theme })), look.theme);
          await before?.(page);
          await open(hash);
          await act?.(page);
          // Lets fades, toasts and tooltips arrive.
          await page.waitForTimeout(name === 'tooltip' ? 900 : 350);
          if (process.env.TODOER_SHOTS) await page.screenshot({ path: join(process.env.TODOER_SHOTS, `${look.name}-${name}.png`) });
          // The faint grey and coral of the dark theme are given by docs/ui.md and reach a little less than 4.5.
          expect(await page.evaluate(findProblems, look.theme === 'dark' ? 3.5 : 4.5)).toEqual([]);
        });
      });
    }
  });
}

/** Runs in the page. */
function findProblems(minContrast: number): string[] {
  const problems = new Set<string>();
  const { innerWidth: width, innerHeight: height } = window;
  const describe = (e: Element): string => `<${e.tagName.toLowerCase()} ${e.className.toString().split(' ')[0]}> "${(e.textContent ?? '').trim().slice(0, 40)}"`;

  if (document.documentElement.scrollWidth > width) problems.add(`page is ${document.documentElement.scrollWidth} wide`);
  if (document.documentElement.scrollHeight > height) problems.add(`page is ${document.documentElement.scrollHeight} tall`);
  for (const box of document.querySelectorAll('[role=dialog], [role=menu], [role=tooltip], [role=toolbar]')) {
    const { left, right, top, bottom } = box.getBoundingClientRect();
    if (left < 0 || top < 0 || right > width + 0.5 || bottom > height + 0.5) problems.add(`off screen: ${describe(box)}`);
    if (box.scrollWidth > box.clientWidth + 1 && getComputedStyle(box).overflowX === 'auto') problems.add(`scrolls sideways: ${describe(box)}`);
  }

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true })!;
  const flatten = (layers: string[]): number[] => {
    paint.fillStyle = '#fff';
    paint.fillRect(0, 0, 1, 1);
    for (const color of layers) {
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
    }
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const light = (rgb: number[]): number => {
    const [r, g, b] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode;
    const element = node.parentElement!;
    if (!node.textContent!.trim() || element.closest('script, style, option, .visually-hidden, [aria-hidden=true], :disabled')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width === 0) continue;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden') continue;
    // Only what is really in front counts; the page behind a dialog is dimmed on purpose.
    const x = Math.min(Math.max(box.left + 3, 0), width - 1);
    const top = document.elementFromPoint(x, box.top + box.height / 2);
    if (!top || !(element.contains(top) || top.contains(element))) continue;

    const layers: string[] = [];
    let opacity = 1;
    for (let e: Element | null = element; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      layers.unshift(s.backgroundColor);
      opacity *= Number(s.opacity);
    }
    if (opacity < 0.95 || style.color === 'rgba(0, 0, 0, 0)') continue;
    const [a, b] = [light(flatten(layers)), light(flatten([...layers, style.color]))].sort((p, q) => q - p) as [number, number];
    const contrast = (a + 0.05) / (b + 0.05);
    if (contrast < minContrast) problems.add(`contrast ${contrast.toFixed(2)}: ${describe(element)}`);

    for (let e: Element | null = element; e && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (!/hidden|clip/.test(s.overflowX) || s.textOverflow === 'ellipsis') continue;
      const edge = e.getBoundingClientRect();
      if (box.right > edge.right + 1 && !element.closest('[class*=pill]')) problems.add(`cut off: ${describe(element)}`);
    }
  }
  return [...problems];
}
