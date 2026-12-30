import type { Locator, Page } from '@playwright/test';
import type { Patch } from '@todoer/core';
import { emptySeed, expect, sampleSeed, seedOf, test } from './helpers.ts';

const sidebar = (page: Page): Locator => page.getByRole('navigation', { name: 'Main' });
const projects = (page: Page): Locator => sidebar(page).getByRole('region', { name: 'Projects' });

async function search(page: Page, text: string): Promise<Locator> {
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search' });
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await page.keyboard.type(text);
  return dialog;
}

test('search: commands with hints, recently viewed, keyboard', async ({ page, open }) => {
  await open('#/project/home');
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
  const dialog = await search(page, '');
  await expect(dialog.getByRole('group', { name: 'Recently viewed' }).getByRole('option')).toHaveText([/Household/]);
  await expect(dialog.getByRole('option', { name: /Go to Calendar/ })).toContainText('GthenU');
  await expect(dialog.getByRole('option', { selected: true })).toHaveText(/Household/);
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('option', { selected: true })).toHaveText(/Go to Home/);
  await page.keyboard.type('upc');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/#\/upcoming$/);
});

test('search: tasks, completed tasks, sections, projects, descriptions', async ({ page, open }) => {
  await open();
  const dialog = await search(page, 'chapter');
  await expect(dialog.getByRole('group', { name: 'Tasks' }).getByRole('option')).toHaveText([/Work through chapter 4/]);
  await expect(dialog.getByRole('group', { name: 'Completed' }).getByRole('option')).toHaveText([/Work through chapter 3.*Spanish course/]);
  const field = dialog.getByRole('searchbox');
  await field.fill('pottery');
  await expect(dialog.getByRole('option').first()).toContainText('She mentioned a pottery class.');
  await field.fill('garden');
  await expect(dialog.getByRole('group', { name: 'Projects' }).getByRole('option')).toHaveText([/Garden shed 2025.*Archived/]);
  await dialog.getByRole('group', { name: 'Sections' }).getByRole('option', { name: /Garden/ }).click();
  await expect(page).toHaveURL(/#\/project\/home$/);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Garden' })).toBeInViewport();

  await search(page, 'zebra');
  await expect(dialog.getByText('Nothing found for "zebra"')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Add task' })).toBeVisible();
});

test('G then P lists only projects', async ({ page, open }) => {
  await open();
  await page.keyboard.press('g');
  await page.keyboard.press('p');
  const dialog = page.getByRole('dialog', { name: 'Go to project' });
  await expect(dialog.getByRole('option')).toHaveCount(7);
  await page.keyboard.type('lisb');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/project\/trip$/);
});

test('project editor: add with every field, then change', async ({ page, open, server }) => {
  await open();
  await page.keyboard.press('Alt+p');
  const add = page.getByRole('dialog', { name: 'Add project' });
  await expect(add.getByLabel('Name')).toBeFocused();
  await page.keyboard.type('Allotment');
  await add.getByLabel('Description').fill('Beds and tools');
  await add.getByLabel('Parent project').selectOption({ value: 'home' });
  await add.getByRole('radio', { name: 'Teal' }).click();
  await add.getByRole('radio', { name: 'Book', exact: true }).click();
  await add.getByRole('radio', { name: 'Board' }).click();
  await add.getByLabel('Add to favorites').check();
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Allotment', level: 1 })).toBeVisible();
  const saved = () => [...server.state().projects.values()].find((p) => p.name === 'Allotment');
  await expect.poll(saved).toMatchObject({
    description: 'Beds and tools', parentId: 'home', color: 'teal', icon: 'book', favorite: true, view: { layout: 'board' },
  });

  // Changes made elsewhere while the dialog is open are kept.
  const row = projects(page).getByRole('link', { name: /^Allotment/ });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit project' });
  await expect(edit.getByLabel('Parent project').locator('option', { hasText: 'Allotment' })).toHaveCount(0);
  server.run({ type: 'project.update', id: saved()!.id, fields: { description: 'From the phone' } });
  await edit.getByLabel('Name').fill('Allotment garden');
  await edit.getByLabel('Parent project').selectOption('');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Cancel' }).click();
  await edit.getByLabel('Name').press('Enter');
  await expect(edit).toHaveCount(0);
  await expect.poll(() => [...server.state().projects.values()].find((p) => p.name === 'Allotment garden'))
    .toMatchObject({ parentId: null, description: 'From the phone', color: 'teal' });
});

test('sidebar menu: favorite, add below, delete says how much goes', async ({ page, open, server }) => {
  await open('#/project/website');
  const menu = async (name: string, item: string): Promise<void> => {
    await projects(page).getByRole('link', { name: new RegExp(`^${name}`) }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: item, exact: true }).click();
  };
  await menu('Household', 'Add to favorites');
  await expect(sidebar(page).getByRole('region', { name: 'Favorites' }).getByRole('link')).toHaveText([/Work/, /Household/]);

  await menu('Work', 'Add project below');
  await page.keyboard.type('Side job');
  await page.keyboard.press('Enter');
  await expect(projects(page).getByRole('listitem')).toHaveText([/Work/, /Website/, /Side job/, /Household/, /Spanish/, /Lisbon/]);

  const before = server.state();
  await menu('Work', 'Delete');
  const ask = page.getByRole('dialog', { name: 'Delete project?' });
  await expect(ask).toContainText('This deletes "Work", its 1 subproject and 25 tasks (1 completed).');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(server.state().projects.get('work')?.deleted).toBe(false);
  await menu('Work', 'Delete');
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => server.state().projects.get('website')?.deleted).toBe(true);
  const live = (s: typeof before): number => [...s.tasks.values()].filter((t) => !t.deleted).length;
  expect(live(before) - live(server.state())).toBe(25);
});

test('archive, the archived list, restore and delete', async ({ page, open, server }) => {
  await open('#/project/website');
  await projects(page).getByRole('link', { name: /^Work/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(page).toHaveURL(/#\/home$/);
  await projects(page).getByRole('button', { name: 'Archived projects' }).click();
  const list = page.getByRole('dialog', { name: 'Archived projects' });
  await expect(list.getByRole('listitem')).toHaveText([/Work/, /Website/, /Garden shed/]);
  await list.getByRole('button', { name: 'Restore Work' }).click();
  await expect(list.getByRole('listitem')).toHaveText([/Garden shed/]);
  await list.getByRole('button', { name: 'Delete Garden shed 2025' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete project?' })).toContainText('1 task');
  await page.keyboard.press('Enter');
  await expect(list.getByText('No archived projects.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(projects(page).getByRole('link', { name: /^Website/ })).toBeVisible();
  await expect.poll(() => server.state().projects.get('old')?.deleted).toBe(true);
});

test('dropping into a folded project opens it', async ({ page, open, server }) => {
  await open();
  const row = (name: string): Locator => projects(page).getByRole('listitem').filter({ hasText: name });
  await page.getByRole('button', { name: 'Subprojects of Work' }).click();
  await expect(row('Website')).toHaveCount(0);
  const a = (await row('Lisbon').boundingBox())!;
  const b = (await row('Work').boundingBox())!;
  await page.mouse.move(a.x + 60, a.y + 17);
  await page.mouse.down();
  await page.mouse.move(b.x + 60, b.y + 17, { steps: 8 });
  await page.mouse.up();
  await expect(projects(page).getByRole('listitem')).toHaveText([/Work/, /Website/, /Lisbon/, /Household/, /Spanish/]);
  await expect.poll(() => server.state().projects.get('trip')?.parentId).toBe('work');
});

test('closing the sidebar while a project is dragged drops it nowhere', async ({ page, open, server }) => {
  await open();
  const row = (name: string): Locator => projects(page).getByRole('listitem').filter({ hasText: name });
  const a = (await row('Lisbon').boundingBox())!;
  const b = (await row('Household').boundingBox())!;
  const before = server.state().projects.get('trip');
  await page.mouse.move(a.x + 60, a.y + 17);
  await page.mouse.down();
  await page.mouse.move(b.x + 60, b.y + 17, { steps: 8 });
  await page.keyboard.press('m');
  await expect(sidebar(page)).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.press('m');
  await expect(projects(page).getByRole('listitem')).toHaveText([/Work/, /Website/, /Household/, /Spanish/, /Lisbon/]);
  expect(server.state().projects.get('trip')).toEqual(before);
  // The sidebar works as before.
  await projects(page).getByRole('link', { name: /Lisbon/ }).click();
  await expect(page).toHaveURL(/#\/project\/trip$/);
});

test('settings: theme, week start, goals and sync, kept after a reload', async ({ page, open, server }) => {
  await open('#/completed');
  const goals = page.getByRole('region', { name: 'Goals' });
  await expect(goals.getByRole('group', { name: 'Today' })).toContainText('0 of 5 tasks');
  await expect(goals.getByRole('group', { name: 'This week' })).toContainText('5 of 25 tasks');
  await goals.getByRole('button', { name: 'Edit goals' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByLabel('Tasks per day').fill('1');
  await dialog.getByLabel('Tasks per week').fill('4');
  await expect(goals.getByRole('group', { name: 'Today' })).toContainText('Streak: 4 days');
  await expect(goals.getByRole('group', { name: 'This week' })).toContainText('Streak: 1 week');

  await dialog.getByRole('button', { name: 'General' }).click();
  // The three days before Monday no longer count.
  await dialog.getByRole('radio', { name: 'Monday' }).click();
  await dialog.getByRole('radio', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('radio', { name: 'Same as system' })).toBeChecked();
  await page.keyboard.press('ArrowLeft');

  await dialog.getByRole('button', { name: 'Sync' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Everything is synced.');
  await expect(dialog.getByText(server.url)).toBeVisible();
  await page.route('**/api/sync', (route) => route.abort());
  await dialog.getByRole('button', { name: 'Sync now' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Offline.');
  await page.unroute('**/api/sync');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(goals.getByRole('group', { name: 'Today' })).toContainText('0 of 1 task');
});

test('completed: by day, reopen, open', async ({ page, open, server }) => {
  await open('#/completed');
  const yesterday = page.getByRole('region', { name: 'Yesterday, Tuesday, March 10' });
  await expect(yesterday.getByRole('listitem')).toHaveCount(3);
  await yesterday.getByRole('checkbox', { name: 'Reopen Sales figures' }).click();
  await expect(yesterday.getByRole('listitem')).toHaveCount(2);
  await expect.poll(() => server.state().tasks.get('review-sales')?.completedAt).toBeNull();
  await page.keyboard.press('z');
  await expect(yesterday.getByRole('listitem')).toHaveCount(3);
  await yesterday.getByRole('button', { name: 'Exercises 1 to 5' }).click();
  await expect(page).toHaveURL(/#\/task\/chapter4-a$/);
});

test('completed: a square for each day', async ({ page, open }) => {
  await open('#/completed');
  const card = page.getByRole('region', { name: 'Activity' });
  const total = card.getByRole('heading', { name: /^\d+ tasks completed in the last year$/ });
  await expect(total).toBeVisible();
  await expect(card.locator('[data-date]')).toHaveCount(365);
  await card.locator('[data-date="2026-03-10"]').hover();
  await expect(card.getByRole('heading')).toHaveText('3 tasks on Tue, Mar 10');
  await expect(page.getByRole('tooltip', { includeHidden: true })).toHaveText('3 tasks on Tue, Mar 10');
  await page.mouse.move(0, 0);
  await expect(total).toBeVisible();
  // The whole year fits beside the open sidebar.
  expect(await card.locator('[data-date]').first().evaluate((e) => {
    const scroller = e.parentElement!.parentElement!;
    return scroller.scrollWidth - scroller.clientWidth;
  })).toBe(0);
});

test('recently deleted: tasks and projects come back, also after a reload', async ({ page, open, server }) => {
  const deleted = (id: string) => server.state().tasks.get(id)?.deleted;
  server.run({ type: 'task.delete', id: 'review' });
  server.run({ type: 'project.delete', id: 'trip' });
  await open('#/home');
  await page.getByRole('link', { name: 'Recently deleted' }).click();
  await expect(page.getByRole('heading', { name: 'Recently deleted', level: 1 })).toBeVisible();
  const today = page.getByRole('region', { name: /^Today, Wednesday, March 11/ });
  const review = today.getByRole('listitem').filter({ hasText: 'Quarterly review' });
  await expect(review).toContainText(/subtask/);
  await expect(review).toContainText('Work');
  await page.reload();
  await review.getByRole('button', { name: 'Restore Quarterly review' }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole('status', { name: 'Notifications' })).toContainText('"Quarterly review" restored to Work');
  await expect.poll(() => [deleted('review'), deleted('review-slides')]).toEqual([false, false]);
  await page.getByRole('status', { name: 'Notifications' }).getByRole('button', { name: 'Undo' }).click();
  await expect(review).toHaveCount(1);
  await expect.poll(() => deleted('review')).toBe(true);

  const name = server.state().projects.get('trip')!.name;
  await today.getByRole('button', { name: `Restore ${name}` }).click();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${name}`) }).first()).toBeVisible();
  await expect.poll(() => deleted('hotel')).toBe(false);
});

test('shortcut help can be filtered', async ({ page, open }) => {
  await open();
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await page.keyboard.type('deadline');
  await expect(dialog.getByRole('term')).toHaveText(['Set deadline', 'Remove deadline']);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

const LONG = ((): Patch[] => Array.from({ length: 2000 }, (_, i) => {
  const completedAt = new Date(Date.parse('2026-03-11T13:00:00Z') - i * 4 * 3_600_000).toISOString();
  return {
    type: 'completion', id: `c${i}`, clock: `${String(1_700_000_000_000 + i).padStart(15, '0')}-00000-many`,
    fields: { taskId: `t${i}`, title: `Finished item ${i}`, projectId: 'inbox', dueDate: null, completedAt, deleted: false },
  };
}))();

test.describe('2000 completed', () => {
  test.use({ seed: seedOf([...emptySeed().patches, ...LONG]) });
  test('opens fast and loads more while scrolling', async ({ page, open }) => {
    await open('#/home');
    // Data arrives in pages; the history is complete once the oldest entry can be counted.
    const took = await page.evaluate(async () => {
      const start = performance.now();
      window.location.hash = '#/completed';
      while (!document.querySelector('main time')) await new Promise(requestAnimationFrame);
      return performance.now() - start;
    });
    expect(took).toBeLessThan(500);
    const items = page.getByRole('main').getByRole('listitem');
    await expect(items).toHaveCount(100);
    await page.getByRole('button', { name: 'Show more' }).scrollIntoViewIfNeeded();
    await expect(items).toHaveCount(200);
    await expect(page.getByRole('region', { name: 'Goals' }).getByRole('group', { name: 'Today' })).toContainText('Streak: 333 days');
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, seed: sampleSeed() });
  test('search, settings and the editor fit', async ({ page, open }) => {
    await open('#/completed');
    const fits = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await fits()).toBe(390);
    const activity = page.getByRole('region', { name: 'Activity' });
    await expect(activity.locator('[data-date="2026-03-11"]')).toBeInViewport();
    await activity.locator('[data-date="2026-03-10"]').tap();
    await expect(activity.getByRole('heading')).toHaveText('3 tasks on Tue, Mar 10');
    await page.getByRole('button', { name: 'Browse' }).click();
    const drawer = page.getByRole('dialog', { name: 'Browse' });
    // Holding a finger on a project drags it, so it must not open the menu as well.
    const prevented = await drawer.getByRole('link', { name: /^Household/ }).evaluate((link) =>
      !link.dispatchEvent(new PointerEvent('contextmenu', { pointerType: 'touch', bubbles: true, cancelable: true })));
    expect(prevented).toBe(true);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Settings' }).click();
    const box = (await page.getByRole('dialog', { name: 'Settings' }).boundingBox())!;
    expect([Math.round(box.width), Math.round(box.y + box.height)]).toEqual([390, 800]);
    expect(await fits()).toBe(390);
    await page.keyboard.press('Escape');
    // Closing a sheet goes back one step a moment later (ui/back.ts), which would undo opening the next address.
    await expect.poll(() => page.evaluate(() => (history.state as { guard?: boolean } | null)?.guard ?? false)).toBe(false);
    await open('#/search');
    await page.getByRole('searchbox').fill('lisbon');
    await page.getByRole('option', { name: /Trip to Lisbon/ }).click();
    await expect(page).toHaveURL(/#\/project\/trip$/);
  });
});
