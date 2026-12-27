/** Daily use across the borders between features: several devices and tabs, reloads, midnight, undo, and typing. */
import type { Locator, Page } from '@playwright/test';
import type { Command, State } from '@todoer/core';
import { REMINDERS } from '../../src/features.ts';
import { expect, openApp, sampleSeed, SeedBuilder, test } from './helpers.ts';

const byId = (page: Page | Locator, id: string): Locator => page.locator(`[data-task-id="${id}"]:not([data-leaving])`);
const titled = (state: State, title: string) => [...state.tasks.values()].filter((t) => t.title === title && !t.deleted);
const nameField = (page: Page | Locator): Locator => page.getByRole('textbox', { name: 'Task name' });
const toast = (page: Page): Locator => page.getByRole('status', { name: 'Notifications' });

/** The computer wakes up, or the clock moves on, at another time. */
async function timeIs(page: Page, iso: string): Promise<void> {
  await page.clock.setFixedTime(new Date(iso));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

async function grab(page: Page, from: Locator): Promise<void> {
  const box = (await from.boundingBox())!;
  const x = box.x + Math.min(200, box.width / 2);
  const y = box.y + Math.min(20, box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 12, { steps: 4 });
}

test.describe('several devices', () => {
  test('a title that is only clicked, not changed, keeps what another device writes', async ({ page, open, server }) => {
    await open('#/task/knives');
    await nameField(page).click();
    server.run({ type: 'task.update', id: 'knives', fields: { title: 'Sharpen all knives' } });
    await expect(page.getByRole('dialog', { name: 'Sharpen all knives' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Description' }).click();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.waitForTimeout(500);
    expect(server.state().tasks.get('knives')?.title).toBe('Sharpen all knives');
  });

  test('offline changes in two tabs and on another device all arrive once', async ({ page, open, server, context }) => {
    await open('#/project/home');
    const other = await context.newPage();
    await openApp(other, server, '#/project/home');
    await expect(byId(other, 'knives')).toBeVisible();
    await context.route('**/api/**', (route) => route.abort());
    for (const [tab, title] of [[page, 'From the first tab'], [other, 'From the second tab']] as const) {
      await tab.bringToFront();
      await tab.keyboard.press('q');
      await nameField(tab.getByRole('dialog')).fill(title);
      await tab.keyboard.press('Enter');
      await expect(tab.getByRole('dialog')).toHaveCount(0);
    }
    await page.bringToFront();
    await page.getByRole('checkbox', { name: 'Complete Sharpen the knives' }).click();
    server.run({ type: 'task.update', id: 'knives', fields: { priority: 1 } });
    server.run({ type: 'task.add', title: 'From the phone', projectId: 'home' });
    // Closing a tab whose request is just being blocked can hang the browser, and the lock on syncing with it.
    await other.goto('about:blank');
    await other.close();
    await page.reload();
    await expect(byId(page, 'oven')).toBeVisible();
    await context.unroute('**/api/**');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('From the phone')).toHaveCount(1);
    await expect.poll(() => titled(server.state(), 'From the second tab').length).toBe(1);
    const state = server.state();
    expect(titled(state, 'From the first tab')).toHaveLength(1);
    expect(state.tasks.get('knives')).toMatchObject({ priority: 1 });
    expect(state.tasks.get('knives')?.completedAt).not.toBeNull();
    await expect(page.getByRole('button', { name: /^Offline/ })).toHaveCount(0);
  });
});

test.describe('two tabs', () => {
  test('undo in one takes back only what was done there', async ({ page, open, server, context }) => {
    await open('#/project/home');
    const other = await context.newPage();
    await openApp(other, server, '#/project/home');
    await page.getByRole('checkbox', { name: 'Complete Sharpen the knives' }).click();
    await expect(byId(other, 'knives')).toHaveCount(0);
    await other.getByRole('checkbox', { name: 'Complete Clean the oven' }).click();
    await expect(byId(page, 'oven')).toHaveCount(0);
    await page.keyboard.press('z');
    await expect(byId(other, 'knives')).toBeVisible();
    await expect.poll(() => server.state().tasks.get('knives')?.completedAt).toBeNull();
    expect(server.state().tasks.get('oven')?.completedAt).toBeTruthy();
    await other.keyboard.press('z');
    await expect(byId(page, 'oven')).toBeVisible();
  });

  test('a project or task deleted elsewhere while it is open', async ({ page, open, server }) => {
    await open('#/project/home');
    await byId(page, 'knives').getByText('Sharpen the knives').click();
    const dialog = page.getByRole('dialog', { name: 'Sharpen the knives' });
    await expect(dialog).toBeVisible();
    server.run({ type: 'project.delete', id: 'home' });
    await expect(page.getByText('Sharpen the knives')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByText('This project does not exist any more')).toBeVisible();
    // Nothing on the screen gets in the way of going on.
    await page.keyboard.press('q');
    await page.keyboard.type('Still works');
    await page.keyboard.press('Enter');
    await expect.poll(() => titled(server.state(), 'Still works')[0]?.projectId).toBe('inbox');
  });
});

test.describe('unfinished text', () => {
  test('a title being edited is saved when the window is reloaded', async ({ page, open, server }) => {
    await open('#/task/knives');
    await nameField(page).fill('Sharpen the kitchen knives');
    await page.reload();
    await expect(page.getByRole('dialog', { name: 'Sharpen the kitchen knives' })).toBeVisible();
    await expect.poll(() => server.state().tasks.get('knives')?.title).toBe('Sharpen the kitchen knives');
  });

  test('a half-typed task in a list is still there after another screen, another layout and a reload', async ({ page, open, server }) => {
    await open('#/project/home');
    await page.keyboard.press('a');
    await page.keyboard.type('Order new filters');
    await page.getByRole('link', { name: /^Calendar/ }).click();
    await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
    await page.goBack();
    await expect(nameField(page)).toHaveValue('Order new filters');
    await page.reload();
    await expect(nameField(page)).toHaveValue('Order new filters');
    await nameField(page).press('Enter');
    await expect.poll(() => titled(server.state(), 'Order new filters').length).toBe(1);
    await expect(nameField(page)).toHaveValue('');
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(byId(page, 'oven')).toBeVisible();
    await expect(nameField(page)).toHaveCount(0);
  });
});

test.describe('unfinished text elsewhere', () => {
  test('Quick Add comes back after a reload with its chips', async ({ page, open, server }) => {
    await open('#/upcoming');
    await page.keyboard.press('q');
    await page.keyboard.type('Water the ferns tomorrow p1');
    await page.keyboard.press('Tab');
    await page.keyboard.type('The big ones first');
    await page.reload();
    const dialog = page.getByRole('dialog', { name: 'Add task' });
    await expect(nameField(dialog)).toHaveValue('Water the ferns tomorrow p1');
    await expect(dialog.getByRole('textbox', { name: 'Description' })).toHaveValue('The big ones first');
    await nameField(dialog).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => titled(server.state(), 'Water the ferns')[0]).toMatchObject({ priority: 1, due: { date: '2026-03-12' }, description: 'The big ones first' });
    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(dialog).toHaveCount(0);
  });

  test('discarded text stays discarded', async ({ page, open }) => {
    await open('#/task/oven');
    const dialog = page.getByRole('dialog', { name: 'Clean the oven' });
    await dialog.getByRole('button', { name: 'Add subtask' }).click();
    await page.keyboard.type('Half a');
    await page.reload();
    await expect(dialog.locator('[data-editor] textarea').first()).toHaveValue('Half a');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Discard' }).click();
    await byId(page, 'oven').getByText('Clean the oven').click();
    await expect(dialog.getByRole('button', { name: 'Add subtask' })).toBeVisible();
    await expect(dialog.locator('[data-editor]')).toHaveCount(0);
  });

  test('Escape in a changed description asks first', async ({ page, open, server }) => {
    await open('#/task/oven');
    const field = page.getByRole('textbox', { name: 'Description' });
    await field.fill('Three long paragraphs');
    await field.press('Escape');
    const ask = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Three long paragraphs');
    await field.press('Escape');
    await ask.getByRole('button', { name: 'Discard' }).click();
    await expect(field).toHaveValue('');
    expect(server.state().tasks.get('oven')?.description).toBe('');
    await expect(page.getByRole('dialog', { name: 'Clean the oven' })).toBeVisible();
  });
});

test.describe('double clicks', () => {
  test('on the checkbox of a repeating task finish one occurrence', async ({ page, open, server }) => {
    await open('#/project/home');
    await page.getByRole('checkbox', { name: 'Complete Water the plants' }).dblclick();
    await expect.poll(() => server.state().tasks.get('plants')?.due?.date).toBe('2026-03-14');
    await page.waitForTimeout(300);
    expect([...server.state().completions.values()].filter((c) => c.taskId === 'plants')).toHaveLength(1);
  });

  test('in the calendar do not reach the task that moves up', async ({ page, open, server }) => {
    await open('#/project/trip');
    await page.getByRole('button', { name: 'Next month' }).click().catch(() => {});
    const done = () => [...server.state().tasks.values()].filter((t) => t.projectId === 'trip' && t.completedAt !== null).length;
    const cell = page.locator('[data-day="2026-03-28"]');
    if (!(await cell.isVisible())) await page.getByRole('button', { name: 'Today' }).click();
    await cell.getByRole('checkbox').first().dblclick();
    await expect.poll(done).toBe(1);
    await page.waitForTimeout(300);
    expect(done()).toBe(1);
  });
});

test.describe('midnight', () => {
  test('moves the tasks of the day before to Missed, and adds to the new day', async ({ page, open, server }) => {
    await open('#/home');
    const today = page.getByRole('region', { name: 'Due today' });
    await today.getByRole('button', { name: 'Add task' }).click();
    await page.keyboard.type('Late idea');
    await timeIs(page, '2026-03-12T04:00:30.000Z');
    await expect(page.getByText('Thursday, March 12')).toBeVisible();
    await expect(byId(page.getByRole('region', { name: 'Missed' }), 'expenses')).toBeVisible();
    await expect(byId(today, 'oneonone')).toBeVisible();
    await expect(nameField(today)).toHaveValue('Late idea');
    await nameField(today).press('Enter');
    await expect(today.getByText('Late idea')).toBeVisible();
    await expect.poll(() => titled(server.state(), 'Late idea')[0]?.due?.date).toBe('2026-03-12');
  });
});

test.describe('undo', () => {
  const visible = (state: State): unknown => ({
    tasks: [...state.tasks.values()].filter((t) => !t.deleted).map((t) => ({ ...t })).sort((a, b) => (a.id < b.id ? -1 : 1)),
    sections: [...state.sections.values()].filter((s) => !s.deleted).sort((a, b) => (a.id < b.id ? -1 : 1)),
    projects: [...state.projects.values()].filter((p) => !p.deleted).sort((a, b) => (a.id < b.id ? -1 : 1)),
    completions: [...state.completions.values()].filter((c) => !c.deleted).length,
  });
  const menu = async (page: Page, id: string, item: string): Promise<void> => {
    await byId(page, id).click({ button: 'right' });
    await page.getByRole('menu').locator(`[data-label="${item}"]`).click();
  };
  const hover = (page: Page, id: string): Promise<void> => byId(page, id).hover({ position: { x: 300, y: 12 } });
  const actions: Record<string, (page: Page) => Promise<void>> = {
    'complete with subtasks': (page) => page.getByRole('checkbox', { name: 'Complete Quarterly review' }).click(),
    'complete repeating': (page) => page.getByRole('checkbox', { name: 'Complete Team standup' }).click(),
    delete: (page) => menu(page, 'review', 'Delete'),
    duplicate: (page) => menu(page, 'review', 'Duplicate'),
    tomorrow: (page) => menu(page, 'dentist', 'Tomorrow'),
    'no date': (page) => menu(page, 'dentist', 'No date'),
    priority: (page) => menu(page, 'dentist', 'Priority 1'),
    ...(REMINDERS && { reminder: (page: Page) => menu(page, 'badge', 'Keep as reminder') }),
    indent: async (page) => { await hover(page, 'badge'); await page.keyboard.press('Control+]'); },
    outdent: async (page) => { await hover(page, 'review-costs'); await page.keyboard.press('Control+['); },
    'move to': async (page) => {
      await hover(page, 'review');
      await page.keyboard.press('v');
      await page.keyboard.type('Spanish');
      await page.keyboard.press('Enter');
    },
    'several at once': async (page) => {
      await byId(page, 'badge').click({ modifiers: ['Control'] });
      await byId(page, 'invoice').click({ modifiers: ['Control'] });
      await page.keyboard.press('e');
    },
    drag: async (page) => {
      await grab(page, byId(page, 'expenses'));
      const to = (await byId(page, 'monthly').boundingBox())!;
      await page.mouse.move(to.x + 200, to.y + to.height - 4, { steps: 5 });
      await page.mouse.up();
    },
    edit: async (page) => {
      await hover(page, 'dentist');
      await page.keyboard.press('Control+e');
      await nameField(page).fill('Call the other dentist friday p2 #Household');
      await page.keyboard.press('Enter');
    },
    'section delete': async (page) => {
      await page.getByRole('button', { name: 'Menu for Meetings' }).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    },
    'section duplicate': async (page) => {
      await page.getByRole('button', { name: 'Menu for Meetings' }).click();
      await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    },
  };
  for (const [name, action] of Object.entries(actions)) {
    test(name, async ({ page, open, server }) => {
      await open('#/project/work');
      await expect(byId(page, 'monthly')).toBeVisible();
      const before = visible(server.state());
      await action(page);
      await expect.poll(() => visible(server.state())).not.toEqual(before);
      await page.keyboard.press('z');
      await expect.poll(() => visible(server.state())).toEqual(before);
    });
  }

  test('project delete and archive, done from the project itself, can be taken back', async ({ page, open, server }) => {
    await open('#/project/work');
    const before = visible(server.state());
    for (const item of ['Delete', 'Archive']) {
      await page.getByRole('button', { name: 'Project menu' }).click();
      await page.getByRole('menuitem', { name: item }).click();
      if (item === 'Delete') await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
      await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
      await toast(page).getByRole('button', { name: 'Undo' }).last().click();
      await expect.poll(() => visible(server.state())).toEqual(before);
      await page.getByRole('link', { name: /^Work/ }).first().click();
      await expect(byId(page, 'monthly')).toBeVisible();
    }
  });

  test('folding is no step of its own', async ({ page, open, server }) => {
    await open('#/project/work');
    await page.getByRole('checkbox', { name: 'Complete Renew building badge' }).click();
    await page.getByRole('button', { name: 'Tasks in Meetings' }).click();
    await page.getByRole('button', { name: 'Tasks in Someday' }).click();
    await page.keyboard.press('z');
    await expect(byId(page, 'badge')).toBeVisible();
    await expect.poll(() => server.state().tasks.get('badge')?.completedAt).toBeNull();
  });
});

test.describe('typing', () => {
  const EVERYTHING = 'qaejktdyvxszmghiup 1234 ?/# AEDTVSX';
  const fields: [string, string, (page: Page) => Promise<Locator>][] = [
    ['quick add', '#/project/work', async (page) => { await page.keyboard.press('q'); return nameField(page); }],
    ['quick add description', '#/project/work', async (page) => { await page.keyboard.press('q'); return page.getByRole('textbox', { name: 'Description' }); }],
    ['inline editor', '#/project/work', async (page) => { await page.keyboard.press('a'); return nameField(page); }],
    ['section name', '#/project/work', async (page) => { await page.keyboard.press('s'); return page.getByRole('textbox', { name: 'Section name' }); }],
    ['search', '#/project/work', async (page) => { await page.keyboard.press('Control+k'); return page.getByRole('searchbox'); }],
    ['task title', '#/task/dentist', async (page) => nameField(page)],
    ['task description', '#/task/dentist', async (page) => page.getByRole('textbox', { name: 'Description' })],
    ['project name', '#/project/work', async (page) => { await page.keyboard.press('Alt+p'); return page.getByRole('textbox', { name: 'Name' }); }],
    ['date', '#/project/work', async (page) => { await byId(page, 'dentist').hover(); await page.keyboard.press('t'); return page.getByRole('textbox', { name: 'Type a date' }); }],
  ];
  for (const [name, hash, start] of fields) {
    test(`no shortcut fires in: ${name}`, async ({ page, open, server }) => {
      await open(hash);
      await expect(byId(page, 'monthly').first()).toBeVisible();
      const field = await start(page);
      await field.click();
      await field.press('Control+a');
      await page.keyboard.type(EVERYTHING);
      await expect(field).toHaveValue(EVERYTHING);
      await expect(field).toBeFocused();
      await field.press('Shift+Delete');
      const { tasks } = server.state();
      for (const [id, task] of sampleSeed().state.tasks) expect(tasks.get(id)).toMatchObject({ completedAt: task.completedAt, deleted: false });
      expect(new URL(page.url()).hash).toBe(hash);
    });
  }
});

test.describe('dragging', () => {
  test('ends when the screen changes under it', async ({ page, open, server }) => {
    await open('#/project/work');
    await grab(page, byId(page, 'expenses'));
    await expect(page.locator('[data-drop-line]')).toBeAttached();
    await page.keyboard.press('g');
    await page.keyboard.press('i');
    await expect(byId(page, 'gift')).toBeVisible();
    await page.mouse.up();
    await expect(page.locator('[data-drop-line]')).toHaveCount(0);
    await page.waitForTimeout(150);
    await byId(page, 'gift').hover({ position: { x: 300, y: 12 } });
    await expect(byId(page, 'gift')).toHaveAttribute('data-current');
    expect(await page.evaluate(() => document.documentElement.className)).toBe('');
    expect(server.state().tasks.get('expenses')).toMatchObject({ projectId: 'work', sectionId: null });
  });

  test('a task deleted elsewhere while it is dragged stays deleted', async ({ page, open, server }) => {
    await open('#/project/work');
    await grab(page, byId(page, 'expenses'));
    server.run({ type: 'task.delete', id: 'expenses' });
    await expect(byId(page, 'expenses')).toHaveCount(0);
    const to = (await byId(page, 'monthly').boundingBox())!;
    await page.mouse.move(to.x + 200, to.y + 4, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator('[data-drop-line]')).toHaveCount(0);
    expect(server.state().tasks.get('expenses')?.deleted).toBe(true);
  });

  test('a grouped board card and a calendar entry can be dropped on a project', async ({ page, open, server }) => {
    server.run({ type: 'project.update', id: 'website', fields: { view: { groupBy: 'priority' } } });
    const target = page.getByRole('region', { name: 'Projects' }).getByRole('link', { name: /^Household/ });
    const dropOnHousehold = async (from: Locator): Promise<void> => {
      await grab(page, from);
      const box = (await target.boundingBox())!;
      await page.mouse.move(box.x + 60, box.y + 12, { steps: 8 });
      await page.mouse.up();
    };
    await open('#/project/website');
    await dropOnHousehold(byId(page, 'forms'));
    await expect.poll(() => server.state().tasks.get('forms')?.projectId).toBe('home');
    await page.getByRole('link', { name: /^Calendar/ }).click();
    await dropOnHousehold(byId(page, 'hotel').first());
    await expect.poll(() => server.state().tasks.get('hotel')).toMatchObject({ projectId: 'home', due: { date: '2026-03-20' } });
  });

  test('next to a task whose parent is hidden by a filter, a task does not end up inside that parent', async ({ page, open, server }) => {
    server.run({ type: 'project.update', id: 'work', fields: { view: { filterPriority: [2, 3] } } });
    await open('#/project/work');
    // "Draft slides" is a subtask of "Quarterly review", which is P1 and not shown.
    await expect(byId(page, 'review-slides')).toBeVisible();
    await grab(page, byId(page, 'survey'));
    const to = (await byId(page, 'review-slides').boundingBox())!;
    const from = (await byId(page, 'survey').boundingBox())!;
    await page.mouse.move(from.x + 200, to.y + to.height - 5, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => server.state().tasks.get('survey')?.sectionId).toBe('meetings');
    expect(server.state().tasks.get('survey')?.parentId).toBeNull();
  });
});

test('the chosen first day of the week is used in every calendar', async ({ page, open }) => {
  await open('#/upcoming');
  await page.evaluate(() => localStorage.setItem('todoer.settings', JSON.stringify({ weekStart: 1 })));
  await page.reload();
  const first = page.locator('main [data-day]').first();
  await expect(first).toHaveAttribute('data-day', '2026-02-23');
  await page.getByText('Week', { exact: true }).click();
  await expect(first).toHaveAttribute('data-day', '2026-03-09');
  await page.keyboard.press('q');
  await page.getByRole('button', { name: 'Date', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Date' }).locator('[data-day]').first()).toHaveAttribute('data-day', '2026-02-23');
  await expect(page.getByRole('dialog', { name: 'Date' }).getByRole('columnheader').first()).toHaveAttribute('abbr', 'Monday');
});

test('reminders have no date anywhere, but can get a deadline', async ({ page, open, server }) => {
  test.skip(!REMINDERS, 'Reminders are turned off');
  await open('#/project/home');
  const row = byId(page, 'passport');
  await expect(row).toBeVisible();
  await expect(row.getByText('Feb 19')).toHaveCount(0);
  // Its checkbox has another shape than that of a task.
  await expect(row.getByRole('checkbox')).toHaveCSS('border-radius', '30%');
  await expect(row.getByRole('checkbox')).toHaveAccessibleDescription('Reminder');
  await expect(byId(page, 'plants').getByRole('checkbox')).toHaveCSS('border-radius', '50%');
  // The date it had before that rule is gone from the data as well.
  await expect.poll(() => server.state().tasks.get('passport')?.due).toBeNull();
  await row.hover();
  await expect(row.getByRole('button', { name: 'Set date' })).toHaveCount(0);
  await page.keyboard.press('t');
  await expect(page.getByText('Reminders have no date.')).toBeVisible();
  await row.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitem', { name: 'Deadline' })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Tomorrow' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await row.hover();
  await row.getByRole('button', { name: 'Set deadline' }).click();
  await page.getByRole('dialog', { name: 'Deadline' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await expect.poll(() => server.state().tasks.get('passport')?.deadline).toBe('2026-03-12');
  await page.evaluate(() => { location.hash = '#/upcoming'; });
  await expect(page.locator('[data-task-id="passport"]').first()).toBeVisible();
  await expect(page.locator('[data-task-id="warranty"]')).toHaveCount(0);
});

test('a change survives closing the window right after it', async ({ page, open, server, context }) => {
  await open('#/project/home');
  await expect(byId(page, 'knives')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Complete Sharpen the knives' }).click();
  await page.close();
  const next = await context.newPage();
  await openApp(next, server, '#/project/home');
  await expect(byId(next, 'oven')).toBeVisible();
  await expect(byId(next, 'knives')).toHaveCount(0);
  await expect.poll(() => server.state().tasks.get('knives')?.completedAt).toBeTruthy();
});

test.describe('keyboard', () => {
  test('goes on from the same place after a task left the list through a picker', async ({ page, open, server }) => {
    await open('#/home');
    const today = page.getByRole('group', { name: 'Due today' });
    await expect(byId(today, 'expenses')).toBeVisible();
    const ids = await today.locator('[data-task-id]').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.taskId!));
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await expect(byId(today, ids[1]!)).toBeFocused();
    await page.keyboard.press('t');
    await page.keyboard.type('fri');
    await page.keyboard.press('Enter');
    await expect(byId(today, ids[1]!)).toHaveCount(0);
    await expect(byId(today, ids[2]!)).toBeFocused();
    await page.keyboard.press('j');
    await expect(byId(today, ids[3]!)).toBeFocused();
    await expect.poll(() => server.state().tasks.get(ids[1]!)?.due?.date.slice(0, 10)).toBe('2026-03-13');
  });

  test('focus returns after each layer: picker, task, search, Quick Add', async ({ page, open }) => {
    await open('#/project/home');
    await expect(byId(page, 'knives')).toBeVisible();
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    const row = page.locator('[data-task-id][data-current]');
    await expect(row).toBeFocused();
    const id = await row.getAttribute('data-task-id');
    for (const key of ['t', 'y', 'v', 'd', 'q', 'Control+k', '?', 'Enter', 'Control+e']) {
      await page.keyboard.press(key);
      await expect(byId(page, id!).and(page.locator(':focus'))).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(byId(page, id!), `after ${key}`).toBeFocused();
    }
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog').first();
    await dialog.getByRole('button', { name: /^Priority/ }).click();
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('button', { name: /^Priority/ })).toBeFocused();
    await expect(dialog).toBeVisible();
  });

  test('the task keys act on the calendar entry under the mouse', async ({ page, open, server }) => {
    await open('#/project/trip');
    const task = (id: string) => server.state().tasks.get(id);
    await byId(page, 'hotel').last().hover();
    await page.keyboard.press('y');
    await page.keyboard.press('2');
    await expect.poll(() => task('hotel')?.priority).toBe(2);
    await byId(page, 'hotel').last().hover();
    await page.keyboard.press('t');
    await page.keyboard.type('mar 25');
    await page.keyboard.press('Enter');
    await expect.poll(() => task('hotel')?.due?.date).toBe('2026-03-25');
    await byId(page, 'pack').hover();
    await page.keyboard.press('Control+e');
    await expect(nameField(page.getByRole('dialog', { name: 'Edit task' }))).toHaveValue('Pack');
    await page.keyboard.press('Escape');
    await byId(page, 'pack').hover();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Pack' })).toBeVisible();
    await page.keyboard.press('Escape');
    await byId(page, 'pack').hover();
    await page.keyboard.press('e');
    await expect.poll(() => task('pack')?.completedAt).toBeTruthy();
  });
});

test('a section found by searching is unfolded', async ({ page, open, server }) => {
  const { id, name, projectId } = [...server.state().sections.values()].find((x) => x.projectId === 'work' && !x.archivedAt && !x.deleted)!;
  server.run({ type: 'section.update', id, fields: { collapsed: true } });
  await open('#/home');
  await page.keyboard.press('Control+k');
  await page.keyboard.type(name);
  await page.getByRole('option', { name }).first().click();
  const group = page.locator(`[data-group="${id}"]`);
  await expect(group.locator('[data-task-id]').first()).toBeVisible();
  expect(projectId).toBe('work');
});

test('Back in the task dialog keeps a half-typed subtask for later', async ({ page, open }) => {
  await open('#/project/home');
  await byId(page, 'oven').getByText('Clean the oven').click();
  const dialog = page.getByRole('dialog', { name: 'Clean the oven' });
  await dialog.getByRole('button', { name: 'Add subtask' }).click();
  await page.keyboard.type('Buy a sponge');
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await byId(page, 'oven').getByText('Clean the oven').click();
  await expect(nameField(dialog.locator('[data-editor]'))).toHaveValue('Buy a sponge');
});

test.describe('long lists', () => {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  b.run({ type: 'project.add', id: 'long', name: 'Long list' });
  b.run({ type: 'batch', commands: Array.from({ length: 60 }, (_, i): Command => ({ type: 'task.add', id: `t${i}`, title: `Step ${i}`, projectId: 'long' })) });
  b.run({ type: 'section.add', id: 'later', projectId: 'long', name: 'Later' });
  b.run({ type: 'task.add', id: 'last', title: 'The last one', sectionId: 'later' });
  b.run({ type: 'section.update', id: 'later', fields: { collapsed: true } });
  test.use({ seed: b.seed });

  test('scroll while dragging, and a folded section takes a task', async ({ page, open, server }) => {
    await open('#/project/long');
    await grab(page, byId(page, 't0'));
    await page.mouse.move(600, 735, { steps: 5 });
    const head = page.locator('[data-group-head="later"]');
    await expect(async () => {
      await page.mouse.move(600, 735 + (Date.now() % 2));
      const box = (await head.boundingBox())!;
      expect(box.y).toBeLessThan(700);
    }).toPass({ timeout: 15_000 });
    const box = (await head.boundingBox())!;
    await page.mouse.move(600, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => server.state().tasks.get('t0')?.sectionId).toBe('later');
    expect([...server.state().tasks.values()].filter((t) => t.sectionId === 'later')).toHaveLength(2);
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('moving a finger sideways over a board card does nothing to the task', async ({ page, open, server }) => {
    await open('#/project/website');
    const box = (await byId(page, 'photos').boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: box.y + 20 }] });
    const from = Math.max(40, box.x + 20);
    await touch('touchStart', from);
    for (let i = 1; i <= 12; i++) await touch('touchMove', from + i * 12);
    await touch('touchEnd', from);
    await page.waitForTimeout(500);
    expect(server.state().tasks.get('photos')?.completedAt).toBeNull();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
