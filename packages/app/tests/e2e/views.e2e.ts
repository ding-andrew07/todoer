import type { Locator, Page } from '@playwright/test';
import { addDays } from '@todoer/core';
import type { Id, Task } from '@todoer/core';
import { REMINDERS } from '../../src/features.ts';
import { emptySeed, expect, SeedBuilder, test, TEST_NOW } from './helpers.ts';
import type { TestServer } from './helpers.ts';

const task = (server: TestServer, id: Id): Task => server.state().tasks.get(id)!;

/** Drags with the mouse; `at` is where to let go, as a share of the target's size. */
async function drag(page: Page, from: Locator, to: Locator, at: { x: number; y: number } = { x: 0.5, y: 0.5 }): Promise<void> {
  await from.scrollIntoViewIfNeeded();
  const start = (await from.boundingBox())!;
  await page.mouse.move(start.x + Math.min(80, start.width / 2), start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + Math.min(80, start.width / 2) + 12, start.y + start.height / 2 + 4, { steps: 3 });
  const end = (await to.boundingBox())!;
  await page.mouse.move(end.x + end.width * at.x, end.y + end.height * at.y, { steps: 8 });
  // One more event, so the position is taken in before the button goes up.
  await page.mouse.move(end.x + end.width * at.x + 1, end.y + end.height * at.y, { steps: 2 });
  await page.mouse.up();
  // dnd-kit swallows clicks for 50 ms after a drag. No person is that fast.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)));
}

const day = (page: Page, date: string): Locator => page.locator(`[data-day="${date}"]`);
const pill = (scope: Page | Locator, id: Id): Locator => scope.locator(`[data-task-id="${id}"]`);

/** Titles of the tasks in a part of the page, top to bottom, by id. */
const ids = (scope: Locator): Promise<(string | null)[]> =>
  scope.locator('[data-task-id]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-task-id')));

// ---------- Home ----------

test('home: today by priority, and missed', async ({ page, open }) => {
  await open('#/home');
  const today = page.getByRole('region', { name: 'Due today' });
  await expect.poll(() => ids(today)).toEqual(['expenses', 'forms', 'review-slides', 'monthly', 'dentist', 'plants', 'filter']);
  expect(await ids(page.getByRole('region', { name: 'Missed' }))).toEqual(['invoice', 'oven', 'badge']);
});

test('home: calm reminders', async ({ page, open }) => {
  test.skip(!REMINDERS, 'Reminders are turned off');
  await open('#/home');
  const today = page.getByRole('region', { name: 'Due today' });
  const reminders = page.getByRole('region', { name: 'Reminders' });
  await expect.poll(() => ids(reminders)).toEqual(['passport', 'neighbor', 'warranty']);
  // They look unlike tasks, here and in their project.
  await expect(reminders.locator('[data-reminder]')).toHaveCount(3);
  await expect(today.locator('[data-reminder]')).toHaveCount(0);
  await expect(reminders.getByRole('button', { name: 'Add reminder' })).toBeVisible();
  await open('#/project/home');
  await expect(page.locator('[data-reminder]')).toHaveCount(3);
});

test.describe('home: upcoming deadlines', () => {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  // Added last to first, so the order can only come from the deadlines.
  for (let n = 12; n >= 1; n--) b.run({ type: 'task.add', id: `d${n}`, title: `Deadline ${n}`, deadline: addDays(TEST_NOW.date, n) });
  b.run({ type: 'task.add', id: 'passed', title: 'Passed', deadline: addDays(TEST_NOW.date, -1) });
  b.run({ type: 'task.add', id: 'dated', title: 'Only a date', due: b.day(1) });
  test.use({ seed: b.seed });

  test('tasks are not completed from here', async ({ page, open, server }) => {
    await open('#/home');
    const group = page.getByRole('region', { name: 'Upcoming' });
    const refused = page.getByText('Tasks in Upcoming are completed in');
    await expect(pill(group, 'd1')).toBeVisible();
    await expect(group.getByRole('checkbox')).toHaveCount(0);
    // The key, for the current task.
    await pill(group, 'd1').hover();
    await page.keyboard.press('e');
    await expect(refused).toBeVisible();
    // The toolbar and the key, for selected ones.
    await pill(group, 'd1').click({ modifiers: ['Control'] });
    await pill(group, 'd2').click({ modifiers: ['Control'] });
    await page.getByRole('toolbar').getByRole('button', { name: 'Complete' }).click();
    await page.keyboard.press('e');
    await expect(page.getByRole('toolbar')).toContainText('2 selected');
    expect(task(server, 'd1').completedAt).toBeNull();
    expect(task(server, 'd2').completedAt).toBeNull();
    await page.keyboard.press('Escape');

    // Once it is in Due today as well, it can be completed there and leaves both.
    await pill(group, 'd1').click({ button: 'right' });
    await page.getByRole('menuitemradio', { name: 'Today' }).click();
    await page.getByRole('region', { name: 'Due today' }).getByRole('checkbox', { name: 'Complete Deadline 1', exact: true }).click();
    await expect.poll(() => task(server, 'd1').completedAt).not.toBeNull();
    await expect.poll(() => ids(group)).toEqual(['d2', 'd3', 'd4', 'd5', 'd6']);
  });

  test('the next 5, or as many as chosen', async ({ page, open, server }) => {
    const first = (n: number): string[] => Array.from({ length: n }, (_, i) => `d${i + 1}`);
    await open('#/home');
    const group = page.getByRole('region', { name: 'Upcoming' });
    await expect.poll(() => ids(group)).toEqual(first(5));
    await group.getByRole('button', { name: 'Show 5' }).click();
    await page.getByRole('menu').getByText('Show 10', { exact: true }).click();
    await expect.poll(() => ids(group)).toEqual(first(10));
    // Remembered, and the next one moves up when a task is done.
    await page.reload();
    await expect(group.getByRole('button', { name: 'Show 10' })).toBeVisible();
    server.run({ type: 'task.complete', id: 'd1' });
    await expect.poll(() => ids(group)).toEqual(first(11).slice(1));
    await group.getByRole('button', { name: 'Show 10' }).click();
    await page.getByRole('menu').getByText('Show all').click();
    await expect.poll(() => ids(group)).toEqual(first(12).slice(1));
  });
});

test('without reminders, a task marked as one is like any other', async ({ page, open, server }) => {
  test.skip(REMINDERS, 'Reminders are turned on');
  await open('#/home');
  const missed = page.getByRole('region', { name: 'Missed' });
  await expect(missed).toBeVisible();
  await expect(page.getByText(/reminder/i)).toHaveCount(0);
  await pill(missed, 'oven').click({ button: 'right' });
  await expect(page.getByRole('menuitemradio', { name: 'Deadline' })).toBeVisible();
  await expect(page.getByText(/reminder/i)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await open('#/project/home');
  const row = pill(page, 'neighbor');
  await expect(row.getByRole('checkbox')).toHaveCSS('border-radius', '50%');
  await expect(page.locator('[data-reminder]')).toHaveCount(0);
  await row.click();
  await expect(page.getByRole('dialog').getByRole('button', { name: /^Date/ })).toBeVisible();
  await expect(page.getByText(/reminder/i)).toHaveCount(0);
  await page.keyboard.press('Escape');
  // It can get a date, which takes the mark away. Both are one step for Undo.
  await row.click({ button: 'right' });
  await page.getByRole('menuitemradio', { name: 'Tomorrow' }).click();
  await expect.poll(() => task(server, 'neighbor')).toMatchObject({ reminder: false, due: { date: '2026-03-12' } });
  await page.keyboard.press('z');
  await expect.poll(() => task(server, 'neighbor')).toMatchObject({ reminder: true, due: null });
});

test('home: the three actions of a missed task', async ({ page, open, server }) => {
  await open('#/home');
  const missed = page.getByRole('region', { name: 'Missed' });
  await pill(missed, 'oven').hover();
  if (REMINDERS) {
    await pill(missed, 'oven').getByRole('button', { name: 'Keep as reminder' }).click();
    await expect(pill(page.getByRole('region', { name: 'Reminders' }), 'oven')).toBeVisible();
    await expect.poll(() => task(server, 'oven')).toMatchObject({ reminder: true, due: null });
  } else await pill(missed, 'oven').getByRole('button', { name: 'Move to today' }).click();

  // Yesterday 9:00 becomes today 9:00.
  await pill(missed, 'invoice').hover();
  await pill(missed, 'invoice').getByRole('button', { name: 'Move to today' }).click();
  await expect(pill(page.getByRole('region', { name: 'Due today' }), 'invoice')).toBeVisible();
  await expect.poll(() => task(server, 'invoice').due).toEqual({ date: '2026-03-11T09:00', string: '2026-03-11 09:00', recurring: false });

  await pill(missed, 'badge').hover();
  // One button for a date, not also the usual one.
  await expect(pill(missed, 'badge').getByRole('button', { name: 'Set date' })).toHaveCount(0);
  await pill(missed, 'badge').getByRole('button', { name: 'Pick a date' }).click();
  await page.getByRole('button', { name: 'Tomorrow' }).click();
  await expect(missed).toHaveCount(0);
  await expect.poll(() => task(server, 'badge').due?.date).toBe('2026-03-12');
});

test.describe('home: own order', () => {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  for (const [id, priority] of [['a', 1], ['b', 1], ['c', 1], ['x', 2], ['y', 2]] as const) {
    b.run({ type: 'task.add', id, title: `Task ${id}`, priority, due: b.day(0) });
    b.run({ type: 'task.add', id: `old-${id}`, title: `Old ${id}`, priority, due: b.day(-1) });
  }
  test.use({ seed: b.seed });

  test('tasks are dragged within their priority, not out of it', async ({ page, open, server }) => {
    await open('#/home');
    const today = page.getByRole('region', { name: 'Due today' });
    const missed = page.getByRole('region', { name: 'Missed' });
    await expect.poll(() => ids(today)).toEqual(['a', 'b', 'c', 'x', 'y']);
    const order = task(server, 'c').order;
    await drag(page, pill(today, 'c'), pill(today, 'a'), { x: 0.3, y: 0.2 });
    await expect.poll(() => ids(today)).toEqual(['c', 'a', 'b', 'x', 'y']);
    // Dropped among the others, it goes to the nearest end of its own.
    await drag(page, pill(today, 'c'), pill(today, 'y'), { x: 0.3, y: 0.8 });
    await expect.poll(() => ids(today)).toEqual(['a', 'b', 'c', 'x', 'y']);
    await drag(page, pill(today, 'y'), pill(today, 'a'), { x: 0.3, y: 0.2 });
    await expect.poll(() => ids(today)).toEqual(['a', 'b', 'c', 'y', 'x']);
    await drag(page, pill(missed, 'old-b'), pill(missed, 'old-a'), { x: 0.3, y: 0.2 });
    await expect.poll(() => ids(missed)).toEqual(['old-b', 'old-a', 'old-c', 'old-x', 'old-y']);
    // Saved, and the project keeps its own order.
    await expect.poll(() => task(server, 'old-b').homeOrder).not.toBeNull();
    expect(task(server, 'c').order).toBe(order);
    await page.reload();
    await expect.poll(() => ids(today)).toEqual(['a', 'b', 'c', 'y', 'x']);
  });
});

test('home: reminders are dragged into another order', async ({ page, open, server }) => {
  test.skip(!REMINDERS, 'Reminders are turned off');
  await open('#/home');
  const reminders = page.getByRole('region', { name: 'Reminders' });
  await drag(page, pill(reminders, 'warranty'), pill(reminders, 'passport'), { x: 0.3, y: 0.2 });
  await expect.poll(() => ids(reminders)).toEqual(['warranty', 'passport', 'neighbor']);
  await expect.poll(() => task(server, 'warranty').reminderOrder! < task(server, 'passport').reminderOrder!).toBe(true);
});

test('only the lists scroll, never the whole page', async ({ page, open, server }) => {
  for (let i = 0; i < 40; i++) server.run({ type: 'project.add', id: `many${i}`, name: `Project ${i}` });
  await open('#/home');
  await expect(page.getByRole('link', { name: /^Project 39/ })).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
});

test('home: subtasks open and shut below their task', async ({ page, open, server }) => {
  server.run({ type: 'task.add', id: 'badge-photo', title: 'Take a photo', parentId: 'badge' });
  server.run({ type: 'task.add', id: 'badge-form', title: 'Fill in the form', parentId: 'badge', due: { date: '2026-03-07', string: '2026-03-07', recurring: false } });
  await open('#/home');
  const missed = page.getByRole('region', { name: 'Missed' });
  await expect.poll(() => ids(missed)).toEqual(['invoice', 'oven', 'badge-form', 'badge']);
  const count = pill(missed, 'badge').getByRole('button', { name: '0 of 2 subtasks done' });
  await expect(count).toHaveAttribute('aria-expanded', 'false');
  await count.click();
  // The one that is overdue itself is not there twice.
  await expect.poll(() => ids(missed)).toEqual(['invoice', 'oven', 'badge', 'badge-photo', 'badge-form']);
  await expect(count).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Only a missed task has the buttons for missed tasks.
  await pill(missed, 'badge-photo').hover();
  await expect(pill(missed, 'badge-photo').getByRole('button', { name: 'Set date' })).toBeVisible();
  await expect(pill(missed, 'badge-photo').getByRole('button', { name: 'Move to today' })).toHaveCount(0);
  await pill(missed, 'badge-form').hover();
  await expect(pill(missed, 'badge-form').getByRole('button', { name: 'Move to today' })).toBeVisible();

  // Still open after a look at another screen. What is folded in the project is another matter.
  await page.getByRole('link', { name: 'Calendar' }).click();
  await page.getByRole('link', { name: /^Home/ }).click();
  await expect.poll(() => ids(missed)).toEqual(['invoice', 'oven', 'badge', 'badge-photo', 'badge-form']);
  expect(task(server, 'badge').collapsed).toBe(false);

  await page.getByRole('checkbox', { name: 'Complete Take a photo' }).click();
  await expect.poll(() => ids(missed)).toEqual(['invoice', 'oven', 'badge', 'badge-form']);
  await pill(missed, 'badge').getByRole('button', { name: '1 of 2 subtasks done' }).click();
  await expect.poll(() => ids(missed)).toEqual(['invoice', 'oven', 'badge-form', 'badge']);
});

test('home: a button for each group opens and shuts all its subtasks', async ({ page, open, server }) => {
  server.run({ type: 'task.add', id: 'badge-photo', title: 'Take a photo', parentId: 'badge' });
  server.run({ type: 'task.add', id: 'badge-light', title: 'Find good light', parentId: 'badge-photo' });
  server.run({ type: 'task.add', id: 'oven-foil', title: 'Buy foil', parentId: 'oven' });
  server.run({ type: 'task.add', id: 'survey-chart', title: 'Draw a chart', parentId: 'survey' });
  await open('#/home');
  const group = (name: string): Locator => page.getByRole('region', { name });
  const all = (name: string, does: string): Locator => group(name).getByRole('button', { name: `${does} all subtasks` });
  const today = await ids(group('Due today'));
  await all('Missed', 'Expand').click();
  await expect.poll(() => ids(group('Missed'))).toEqual(['invoice', 'oven', 'oven-foil', 'badge', 'badge-photo', 'badge-light']);
  // Only this group, and not what is folded in the project.
  expect(await ids(group('Due today'))).toEqual(today);
  await expect(pill(group('Upcoming'), 'survey-chart')).toHaveCount(0);
  await all('Upcoming', 'Expand').click();
  await expect(pill(group('Upcoming'), 'survey-chart')).toBeVisible();
  await expect(all('Due today', 'Expand')).toBeVisible();

  // With only some open, it shuts those first.
  await pill(group('Missed'), 'badge').getByRole('button', { name: '0 of 1 subtasks done' }).click();
  await expect(pill(group('Missed'), 'badge-photo')).toHaveCount(0);
  await all('Missed', 'Collapse').click();
  await expect.poll(() => ids(group('Missed'))).toEqual(['invoice', 'oven', 'badge']);
  await expect(all('Missed', 'Expand')).toBeVisible();
  expect(task(server, 'badge').collapsed).toBe(false);
});

test('list: a button for each section opens and shuts all its subtasks', async ({ page, open, server }) => {
  server.run({ type: 'task.add', id: 'badge-photo', title: 'Take a photo', parentId: 'badge' });
  await open('#/project/work');
  const meetings = page.getByRole('region', { name: 'Meetings' });
  const shown = await ids(meetings);
  expect(shown).toEqual(expect.arrayContaining(['review-room', 'review-costs']));
  await meetings.getByRole('button', { name: 'Collapse all subtasks' }).click();
  await expect.poll(() => ids(meetings)).toEqual(['standup', 'review', 'oneonone']);
  await expect.poll(() => [task(server, 'review').collapsed, task(server, 'review-numbers').collapsed]).toEqual([true, true]);
  await meetings.getByRole('button', { name: 'Expand all subtasks' }).click();
  await expect.poll(() => ids(meetings)).toEqual(shown);
  // None where there is nothing to fold, and one for the tasks outside of sections, which have no heading.
  await expect(page.getByRole('region', { name: 'Reports' }).getByRole('button', { name: /all subtasks/ })).toHaveCount(0);
  await expect(pill(page, 'badge-photo')).toBeVisible();
  await page.locator('[data-group="none"]').getByRole('button', { name: 'Collapse all subtasks' }).click();
  await expect(pill(page, 'badge-photo')).toHaveCount(0);
  await expect(pill(page, 'review-room')).toBeVisible();
});

test('home: a reminder with open subtasks is dragged as a whole, and past one', async ({ page, open, server }) => {
  test.skip(!REMINDERS, 'Reminders are turned off');
  server.run({ type: 'task.add', id: 'ask', title: 'Ask when', parentId: 'neighbor' });
  server.run({ type: 'task.add', id: 'clean', title: 'Clean it', parentId: 'neighbor' });
  await open('#/home');
  const reminders = page.getByRole('region', { name: 'Reminders' });
  await pill(reminders, 'neighbor').getByRole('button', { name: '0 of 2 subtasks done' }).click();
  await expect.poll(() => ids(reminders)).toEqual(['passport', 'neighbor', 'ask', 'clean', 'warranty']);
  await drag(page, pill(reminders, 'warranty'), pill(reminders, 'ask'), { x: 0.3, y: 0.2 });
  await expect.poll(() => ids(reminders)).toEqual(['passport', 'warranty', 'neighbor', 'ask', 'clean']);
  await drag(page, pill(reminders, 'neighbor'), pill(reminders, 'passport'), { x: 0.3, y: 0.2 });
  await expect.poll(() => ids(reminders)).toEqual(['neighbor', 'ask', 'clean', 'passport', 'warranty']);
  // One added next to a subtask is a plain subtask as well, not another reminder.
  await pill(reminders, 'ask').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add below' }).click();
  await page.keyboard.type('Bring it back');
  await page.keyboard.press('Enter');
  await expect.poll(() => [...server.state().tasks.values()].find((t) => t.title === 'Bring it back')).toMatchObject({ parentId: 'neighbor', reminder: false, due: null });
  const added = [...server.state().tasks.values()].find((t) => t.title === 'Bring it back')!.id;
  server.run({ type: 'task.delete', id: added });
  await page.keyboard.press('Escape');
  await expect.poll(() => ids(reminders)).toEqual(['neighbor', 'ask', 'clean', 'passport', 'warranty']);

  // A subtask has no place among the reminders.
  await drag(page, pill(reminders, 'ask'), pill(reminders, 'warranty'), { x: 0.3, y: 0.8 });
  await page.waitForTimeout(300);
  expect(await ids(reminders)).toEqual(['neighbor', 'ask', 'clean', 'passport', 'warranty']);
  expect(task(server, 'ask')).toMatchObject({ parentId: 'neighbor', reminder: false });
});

test('home: actions for the whole missed group, each one undo step', async ({ page, open, server }) => {
  await open('#/home');
  const missed = page.getByRole('region', { name: 'Missed' });
  if (REMINDERS) {
    await missed.getByRole('button', { name: 'Keep all as reminders' }).click();
    await expect(missed).toHaveCount(0);
    await expect(page.getByText('3 tasks kept as reminders')).toBeVisible();
    await page.keyboard.press('z');
  }
  await expect.poll(() => ids(missed)).toEqual(['invoice', 'oven', 'badge']);

  await missed.getByRole('button', { name: 'Move all to today' }).click();
  await expect(missed).toHaveCount(0);
  await expect.poll(() => ['oven', 'badge', 'invoice'].map((id) => task(server, id).due?.date))
    .toEqual(['2026-03-11', '2026-03-11', '2026-03-11T09:00']);
  await page.keyboard.press('z');

  await missed.getByRole('button', { name: 'Pick a date' }).last().click();
  await page.getByRole('button', { name: 'Tomorrow' }).click();
  await expect(missed).toHaveCount(0);
  await expect.poll(() => task(server, 'invoice').due?.date).toBe('2026-03-12T09:00');
});

test.describe('empty home', () => {
  test.use({ seed: emptySeed() });
  test('says so kindly', async ({ page, open }) => {
    await open('#/home');
    await expect(page.getByText('Nothing due today')).toBeVisible();
    await expect(page.getByText(/Tasks you keep as reminders stay here/)).toHaveCount(REMINDERS ? 1 : 0);
    await expect(page.getByText(/Tasks with a deadline show here/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Missed' })).toHaveCount(0);
  });
});

// ---------- Upcoming ----------

test('month: dragging keeps the time and the repeat rule, and can be undone', async ({ page, open, server }) => {
  await open('#/upcoming');
  await expect(page.getByRole('heading', { name: 'March 2026' })).toBeVisible();
  await expect(day(page, '2026-03-11')).toHaveAttribute('aria-current', 'date');

  const { string } = task(server, 'standup').due!;
  await drag(page, pill(day(page, '2026-03-12'), 'standup'), day(page, '2026-03-18'));
  await expect(pill(day(page, '2026-03-18'), 'standup')).toBeVisible();
  await expect.poll(() => task(server, 'standup').due).toEqual({ date: '2026-03-18T09:30', string, recurring: true });
  // A drag is not a click.
  await expect(page).toHaveURL(/#\/upcoming$/);
  await page.keyboard.press('z');
  await expect(pill(day(page, '2026-03-12'), 'standup')).toBeVisible();

  await drag(page, pill(day(page, '2026-03-12'), 'review'), day(page, '2026-03-24'));
  await expect.poll(() => task(server, 'review').due).toEqual({ date: '2026-03-24T14:00', string: '2026-03-24 14:00', recurring: false });
});

test('month: the title has most of the width, and the tooltip has the rest', async ({ page, open }) => {
  await open('#/upcoming');
  const standup = pill(day(page, '2026-03-12'), 'standup');
  await expect(standup).toContainText('9:30a');
  const share = await standup.evaluate((e) => {
    const title = [...e.querySelectorAll('span')].find((s) => s.textContent === 'Team standup')!;
    return title.getBoundingClientRect().width / e.getBoundingClientRect().width;
  });
  expect(share).toBeGreaterThan(0.5);
  await expect(standup.getByRole('button')).toHaveAttribute('title', 'Team standup, 9:30 AM, has an alert, repeats');
  await expect(standup.getByRole('button')).toHaveAccessibleName(/Team standup\s*9:30 AM/);
});

test('month: a deadline entry moves the deadline, not the date', async ({ page, open, server }) => {
  await open('#/upcoming');
  await drag(page, pill(day(page, '2026-03-13'), 'expenses'), day(page, '2026-03-19'));
  await expect.poll(() => task(server, 'expenses')).toMatchObject({ deadline: '2026-03-19', due: { date: '2026-03-11' } });
});

test('month: "N more" shows the whole day, a click opens the task', async ({ page, open }) => {
  await open('#/upcoming');
  await day(page, '2026-03-11').getByRole('button', { name: /^\d+ more/ }).click();
  const all = page.getByRole('dialog', { name: 'Wednesday, March 11' });
  await expect(all.locator('[data-task-id]')).toHaveCount(7);
  await all.getByRole('button', { name: /^Water the plants/ }).click();
  await expect(page).toHaveURL(/#\/task\/plants$/);
  await expect(all).toHaveCount(0);
});

for (const [where, hash, date, id] of [
  ['the calendar', '#/upcoming', '2026-03-11', 'plants'],
  ['a project', '#/project/trip', '2026-03-27', 'flight'],
] as const) {
  test(`month: tasks are dragged out of the day that "N more" opened, in ${where}`, async ({ page, open, server }) => {
    for (let i = 0; i < 8; i++) {
      server.run({ type: 'task.add', title: `Extra ${i}`, projectId: 'trip', due: { date, string: date, recurring: false } });
    }
    await open(hash);
    const more = day(page, date).getByRole('button', { name: /^\d+ more/ });
    const all = page.getByRole('dialog', { name: /March/ });
    await more.click();
    const start = (await pill(all, id).boundingBox())!;
    await page.mouse.move(start.x + 60, start.y + 10);
    await page.mouse.down();
    await page.mouse.move(start.x + 100, start.y + 30, { steps: 5 });
    await expect(all).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(all).toBeVisible();
    await page.mouse.up();
    await page.waitForTimeout(100);

    // This day lies behind the opened one or close to it.
    const target = date === '2026-03-11' ? '2026-03-18' : '2026-04-03';
    await drag(page, pill(all, id), day(page, target));
    await expect.poll(() => task(server, id).due!.date.slice(0, 10)).toBe(target);
    await expect(all).toHaveCount(0);
    await expect(pill(day(page, target), id)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${hash}$`));
  });
}

test('month: a click on an empty day adds a task there', async ({ page, open, server }) => {
  await open('#/upcoming');
  await day(page, '2026-03-18').click({ position: { x: 40, y: 70 } });
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await expect(dialog).toBeVisible();
  await page.keyboard.type('Pick up parcel');
  await page.keyboard.press('Enter');
  await expect(day(page, '2026-03-18').getByText('Pick up parcel')).toBeVisible();
  await expect.poll(() => [...server.state().tasks.values()].find((t) => t.title === 'Pick up parcel')?.due?.date).toBe('2026-03-18');
});

test('previous, today and next, also with the keyboard', async ({ page, open }) => {
  await open('#/upcoming');
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(page.getByRole('heading', { name: 'April 2026' })).toBeVisible();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByRole('heading', { name: 'May 2026' })).toBeVisible();
  await page.getByRole('button', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { name: 'March 2026' })).toBeVisible();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByRole('heading', { name: 'December 2025' })).toBeVisible();
});

const title = (page: Page, name: string): Locator => page.getByRole('heading', { name, exact: true });
/** The first day of the week at the top of the month view. */
const topDay = (page: Page): Promise<string> => page.locator('[data-weeks]').evaluate((grid) => {
  const top = grid.getBoundingClientRect().top;
  return [...grid.querySelectorAll<HTMLElement>('[data-day]')].find((e) => e.getBoundingClientRect().top > top - 3)!.dataset.day!;
});

test('month: begins with this week and goes on without pages', async ({ page, open }) => {
  await open('#/upcoming');
  expect(await topDay(page)).toBe('2026-03-08');
  // The next month follows below, set apart by its name.
  await expect(day(page, '2026-04-01')).toBeInViewport();
  await expect(day(page, '2026-04-01')).toContainText('April 1');
  await expect(day(page, '2026-04-01')).toHaveCount(1);

  const cell = (await day(page, '2026-03-18').boundingBox())!;
  await page.mouse.move(cell.x + 40, cell.y + 40);
  await page.mouse.wheel(0, cell.height);
  await expect.poll(() => topDay(page)).toBe('2026-03-15');
  await expect(title(page, 'March 2026')).toBeVisible();
  await page.mouse.wheel(0, 2 * cell.height);
  await expect.poll(() => topDay(page)).toBe('2026-03-29');
  await expect(title(page, 'April 2026')).toBeVisible();
  // Only what is near is in the page, however far one goes.
  await page.mouse.wheel(0, 60 * cell.height);
  await expect(title(page, 'May 2027')).toBeVisible();
  expect(await page.locator('[data-day]').count()).toBeLessThan(100);

  await page.getByRole('button', { name: 'Today' }).click();
  await expect.poll(() => topDay(page)).toBe('2026-03-08');
  // The mouse is still on the button.
  await page.mouse.wheel(0, -2 * cell.height);
  await expect.poll(() => topDay(page)).toBe('2026-02-22');
  // Into the current month means to today, and from there to the 1st of the next.
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect.poll(() => topDay(page)).toBe('2026-03-08');
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect.poll(() => topDay(page)).toBe('2026-03-29');
  // Weeks keep their place when the window changes.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(() => topDay(page)).toBe('2026-03-29');
});

test('month: a new day puts its week at the top', async ({ page, open }) => {
  await open('#/upcoming');
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(title(page, 'April 2026')).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-03-16T09:00:00-04:00'));
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
  await expect(day(page, '2026-03-16')).toHaveAttribute('aria-current', 'date', { timeout: 15_000 });
  await expect.poll(() => topDay(page)).toBe('2026-03-15');
});

test('month: a task held at the bottom or the top scrolls along with the weeks', async ({ page, open, server }) => {
  await open('#/upcoming');
  const weeks = (await page.locator('[data-weeks]').boundingBox())!;
  const pick = async (from: Locator): Promise<void> => {
    const start = (await from.boundingBox())!;
    await page.mouse.move(start.x + 40, start.y + 10);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y + 20, { steps: 3 });
  };
  const letGo = async (): Promise<string> => {
    const x = weeks.x + weeks.width * 0.5;
    const y = weeks.y + weeks.height * 0.5;
    await page.mouse.move(x, y, { steps: 6 });
    await page.mouse.move(x + 1, y);
    const under = await page.evaluate(([px, py]) =>
      document.elementsFromPoint(px!, py!).map((e) => e.closest<HTMLElement>('[data-day]')).find(Boolean)!.dataset.day!, [x + 1, y]);
    await page.mouse.up();
    await page.waitForTimeout(60);
    return under;
  };

  await pick(pill(day(page, '2026-03-12'), 'review'));
  await page.mouse.move(weeks.x + 300, weeks.y + weeks.height - 4, { steps: 8 });
  // Long enough for the week it was taken from to leave the page.
  await expect(title(page, 'May 2026')).toBeVisible();
  const there = await letGo();
  expect(there > '2026-05-01').toBe(true);
  await expect.poll(() => task(server, 'review').due?.date).toBe(`${there}T14:00`);
  const stays = await topDay(page);
  await page.waitForTimeout(500);
  expect(await topDay(page)).toBe(stays);

  // Up, also from above the weeks. There is nothing to drop on there.
  await pick(pill(day(page, there), 'review'));
  await page.mouse.move(weeks.x + 300, weeks.y - 30, { steps: 8 });
  await expect(title(page, 'April 2026')).toBeVisible();
  await page.mouse.up();
  await page.waitForTimeout(60);
  expect(task(server, 'review').due?.date).toBe(`${there}T14:00`);
});

test('month: a quick drop on the last week does not scroll', async ({ page, open, server }) => {
  await open('#/upcoming');
  await drag(page, pill(day(page, '2026-03-12'), 'review'), day(page, '2026-04-07'), { x: 0.5, y: 0.9 });
  await expect.poll(() => task(server, 'review').due?.date).toBe('2026-04-07T14:00');
  expect(await topDay(page)).toBe('2026-03-08');
});

test('week: the choice is remembered and tasks move between days', async ({ page, open, server }) => {
  await open('#/upcoming');
  await page.getByText('Week', { exact: true }).click();
  await expect(page.locator('[data-day]')).toHaveCount(7);
  await drag(page, pill(page, 'tomatoes'), day(page, '2026-03-09'));
  await expect.poll(() => task(server, 'tomatoes').due?.date).toBe('2026-03-09');
  await page.reload();
  await expect(page.locator('[data-day]')).toHaveCount(7);
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(day(page, '2026-03-15')).toBeVisible();
});

/** The top of a time in the week by the hour, as a share of the day. */
const hour = (h: number): { x: number; y: number } => ({ x: 0.5, y: h / 24 });
const hours = (page: Page, date: string): Locator => page.locator(`[data-hours="${date}"]`);

test('week by the hour: opens in the morning, a drag sets the time and a click adds at one', async ({ page, open, server }) => {
  await open('#/upcoming');
  await page.getByText('Week', { exact: true }).click();
  const week = page.locator('[data-week]');
  expect(await week.evaluate((e) => e.scrollTop)).toBe(7 * 48 - 10);
  await expect(page.locator('[data-now]')).toHaveCount(1);
  await expect(hours(page, '2026-03-11').locator('[data-task-id="dentist"]')).toBeVisible();

  // From the row on top to a time, which brings the usual alert, and back.
  await drag(page, pill(day(page, '2026-03-14'), 'tomatoes'), hours(page, '2026-03-12'), { x: 0.5, y: (10.25 + 0.05) / 24 });
  await expect.poll(() => task(server, 'tomatoes').due?.date).toBe('2026-03-12T10:15');
  expect(task(server, 'tomatoes').alerts).toMatchObject([{ type: 'relative', minutesBefore: 30 }]);
  await expect(page.getByRole('status', { name: 'Notifications' })).toContainText('Sow tomatoes moved to Mar 12, 10:15 AM');
  await drag(page, pill(hours(page, '2026-03-12'), 'tomatoes'), day(page, '2026-03-13'));
  await expect.poll(() => task(server, 'tomatoes').due?.date).toBe('2026-03-13');
  expect(task(server, 'tomatoes').alerts).toEqual([]);

  // A repeating one keeps its rule.
  const { string } = task(server, 'standup').due!;
  await drag(page, pill(hours(page, '2026-03-12'), 'standup'), hours(page, '2026-03-11'), { x: 0.5, y: (12 + 0.05) / 24 });
  await expect.poll(() => task(server, 'standup').due).toEqual({ date: '2026-03-11T12:00', string, recurring: true });

  const column = (await hours(page, '2026-03-13').boundingBox())!;
  await page.mouse.click(column.x + column.width / 2, column.y + column.height * hour(8.7).y);
  const editor = page.getByRole('dialog', { name: 'Add task' });
  await expect(editor.getByRole('button', { name: /^Date: Friday 8:30 AM/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await day(page, '2026-03-13').click({ position: { x: 60, y: 200 } });
  await expect(editor.getByRole('button', { name: 'Date: Friday', exact: true })).toBeVisible();
});

test('week by the hour: a task held at the bottom scrolls to the evening', async ({ page, open, server }) => {
  await page.setViewportSize({ width: 1200, height: 560 });
  await open('#/upcoming');
  await page.getByText('Week', { exact: true }).click();
  const week = page.locator('[data-week]');
  const from = (await pill(day(page, '2026-03-14'), 'tomatoes').boundingBox())!;
  const box = (await week.boundingBox())!;
  await page.mouse.move(from.x + 50, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 50, box.y + box.height / 2, { steps: 5 });
  await page.mouse.move(from.x + 50, box.y + box.height - 4, { steps: 5 });
  await expect.poll(() => week.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop), { timeout: 10_000 }).toBeLessThanOrEqual(1);
  await expect(page.locator('[data-week]').getByText('11:45 PM')).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => task(server, 'tomatoes').due?.date).toBe('2026-03-14T23:45');
});

test('list: missed first, then day by day, with dragging and more days on scrolling', async ({ page, open, server }) => {
  await open('#/upcoming');
  await page.getByText('List', { exact: true }).click();
  expect(await ids(page.getByRole('region', { name: 'Missed' }))).toEqual(['invoice', 'oven', 'badge']);
  await expect(page.getByRole('heading', { name: 'Mar 12 · Tomorrow · Thursday' })).toBeVisible();
  await drag(page, pill(day(page, '2026-03-12'), 'review').first(), day(page, '2026-03-13'), { x: 0.4, y: 0.5 });
  await expect.poll(() => task(server, 'review').due?.date).toBe('2026-03-13T14:00');
  await expect(day(page, '2026-05-01')).toHaveCount(0);
  for (let i = 0; i < 6; i++) {
    await page.locator('[data-day]').last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(60);
  }
  await expect(day(page, '2026-05-01')).toHaveCount(1);
});

// ---------- Project ----------

test('display menu: grouping, sorting, filters and completed are saved with the project', async ({ page, open, server }) => {
  await open('#/project/work');
  await page.getByRole('button', { name: 'Display' }).click();
  const menu = page.getByRole('dialog', { name: 'Display' });
  await menu.getByLabel('Grouping').selectOption('Priority');
  await expect(page.getByRole('heading', { name: 'Priority 1' })).toBeVisible();
  await menu.getByLabel('Sorting').selectOption('Name');
  await menu.getByLabel('Direction').selectOption('Descending');
  await menu.getByRole('button', { name: 'Priority 1' }).click();
  await menu.getByRole('switch', { name: 'Completed tasks' }).check();
  await expect(page.getByRole('heading', { name: 'Priority 2' })).toHaveCount(0);
  await expect.poll(() => server.state().projects.get('work')!.view).toMatchObject({
    groupBy: 'priority', sortBy: 'title', sortDir: 'desc', filterPriority: [1], showCompleted: true, layout: 'list',
  });
  await menu.getByLabel('Date', { exact: true }).selectOption('No date');
  await expect(page.getByText('No tasks match the filters')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(() => server.state().projects.get('work')!.view).toMatchObject({ filterDue: 'all', filterPriority: [], filterDeadline: 'all' });
  await page.getByRole('button', { name: 'Display' }).click();
  await menu.getByLabel('Deadline', { exact: true }).selectOption('Next 7 days');
  await expect.poll(() => server.state().projects.get('work')!.view.filterDeadline).toBe('week');
  await menu.getByRole('button', { name: 'Reset to default' }).click();
  await expect.poll(() => server.state().projects.get('work')!.view)
    .toMatchObject({ groupBy: 'none', filterPriority: [], filterDeadline: 'all', showCompleted: false });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+V');
  await expect.poll(() => server.state().projects.get('work')!.view.layout).toBe('board');
});

test('sections: add, rename, move, archive, restore, delete', async ({ page, open, server }) => {
  await open('#/project/work');
  const names = (): string[] => [...server.state().sections.values()]
    .filter((s) => s.projectId === 'work' && !s.deleted && s.archivedAt === null)
    .sort((a, b) => (a.order < b.order ? -1 : 1)).map((s) => s.name);
  await expect(page.getByRole('heading', { name: 'Meetings' })).toBeVisible();
  await page.keyboard.press('s');
  await expect(page.getByRole('textbox', { name: 'Section name' })).toBeFocused();
  await page.keyboard.type('Ideas');
  await page.keyboard.press('Enter');
  await expect.poll(names).toEqual(['Meetings', 'Reports', 'Someday', 'Ideas']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Section name' })).toHaveCount(0);

  const menu = async (section: string, item: string): Promise<void> => {
    const heading = page.getByRole('region', { name: section, exact: true });
    await heading.hover();
    await heading.getByRole('button', { name: /menu|more/i }).first().click();
    await page.getByRole('menuitem', { name: item, exact: true }).click();
  };
  await menu('Ideas', 'Rename');
  await page.getByRole('textbox', { name: 'Section name' }).fill('Plans');
  await page.keyboard.press('Enter');
  await expect.poll(names).toEqual(['Meetings', 'Reports', 'Someday', 'Plans']);
  await menu('Reports', 'Move up');
  await expect.poll(names).toEqual(['Reports', 'Meetings', 'Someday', 'Plans']);
  await menu('Meetings', 'Archive');
  await expect(page.getByText('Quarterly review')).toHaveCount(0);
  await expect.poll(names).toEqual(['Reports', 'Someday', 'Plans']);
  await page.getByRole('button', { name: 'Project menu' }).click();
  await page.getByRole('menuitem', { name: 'Restore section' }).click();
  await page.getByRole('menuitem', { name: 'Meetings' }).click();
  await expect(page.getByText('Quarterly review')).toBeVisible();
  await menu('Plans', 'Delete');
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(names).toEqual(['Reports', 'Meetings', 'Someday']);
});

for (const [layout, hash] of [['list', '#/project/work'], ['board', '#/project/website']] as const) {
  test(`${layout}: a click elsewhere closes the form for a new section only while it is empty`, async ({ page, open }) => {
    await open(hash);
    const field = page.getByRole('textbox', { name: 'Section name' });
    const heading = page.getByRole('main').getByRole('heading', { level: 1 });
    await page.getByRole('button', { name: 'Add section' }).click();
    await page.keyboard.type('Ideas');
    await page.keyboard.press('Enter');
    await expect(field).toHaveValue('');
    await field.fill('Half');
    await heading.click();
    await expect(field).toHaveValue('Half');
    await field.fill('');
    await heading.click();
    await expect(field).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add section' })).toBeVisible();
  });
}

test('sections of a list are dragged by their heading', async ({ page, open }) => {
  await open('#/project/work');
  const keys = (): Promise<(string | null)[]> =>
    page.locator('[data-group]').evaluateAll((all) => all.map((g) => g.getAttribute('data-group')));
  await expect.poll(keys).toEqual(['none', 'meetings', 'reports', 'someday']);
  const heading = (key: string): Locator => page.locator(`[data-group-head="${key}"]`);
  await drag(page, heading('someday'), heading('reports'));
  await expect.poll(keys).toEqual(['none', 'meetings', 'someday', 'reports']);
  await page.keyboard.press('z');
  await expect.poll(keys).toEqual(['none', 'meetings', 'reports', 'someday']);
});

test('board: a sorted board only changes the section', async ({ page, open, server }) => {
  server.run({ type: 'project.update', id: 'website', fields: { view: { sortBy: 'title' } } });
  await open('#/project/website');
  await drag(page, pill(column(page, 'todo'), 'photos'), column(page, 'doing'));
  await expect.poll(() => task(server, 'photos').sectionId).toBe('doing');
});

const column = (page: Page, key: string): Locator => page.locator(`[data-column="${key}"]`);

test('board: cards move between and within columns', async ({ page, open, server }) => {
  await open('#/project/website');
  await expect(page.getByRole('heading', { name: '(No Section)' })).toBeVisible();
  // In front of the second card.
  await drag(page, pill(column(page, 'doing'), 'forms'), pill(column(page, 'todo'), 'photos'), { x: 0.5, y: 0.2 });
  await expect.poll(() => ids(column(page, 'todo'))).toEqual(['texts', 'forms', 'forms-spam', 'photos', 'contrast']);
  await expect.poll(() => [task(server, 'forms').sectionId, task(server, 'forms-spam').sectionId]).toEqual(['todo', 'todo']);

  await drag(page, pill(column(page, 'todo'), 'texts'), column(page, 'todo'), { x: 0.5, y: 0.95 });
  await expect.poll(() => ids(column(page, 'todo'))).toEqual(['forms', 'forms-spam', 'photos', 'contrast', 'texts']);

  await drag(page, pill(column(page, 'todo'), 'photos'), column(page, 'none'), { x: 0.5, y: 0.8 });
  await expect.poll(() => ids(column(page, 'none'))).toEqual(['logo', 'photos']);
  await expect.poll(() => task(server, 'photos').sectionId).toBeNull();
});

test('board: columns reorder, and get cards and sections of their own', async ({ page, open, server }) => {
  await open('#/project/website');
  await drag(page, column(page, 'doing').getByRole('heading'), column(page, 'todo'), { x: 0.05, y: 0.5 });
  const keys = (): Promise<(string | null)[]> =>
    page.locator('[data-column]').evaluateAll((all) => all.map((c) => c.getAttribute('data-column')));
  await expect.poll(keys).toEqual(['none', 'doing', 'todo', 'done']);
  await page.getByRole('button', { name: 'Add section' }).click();
  await page.keyboard.type('Later');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Later' })).toBeVisible();
  await expect.poll(() => [...server.state().sections.values()].some((s) => s.name === 'Later' && s.projectId === 'website')).toBe(true);
});

test('board: sections are made wider by their edge, or all at once in the Display menu', async ({ page, open }) => {
  await open('#/project/website');
  const width = async (key: string): Promise<number> => Math.round((await column(page, key).boundingBox())!.width);
  const edge = (key: string): Locator => page.locator('[data-stack]').filter({ has: column(page, key) }).getByRole('separator', { name: /^Width of/ });
  const pull = async (key: string, by: number): Promise<void> => {
    const box = (await edge(key).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + by, box.y + 220, { steps: 5 });
    await page.mouse.up();
  };
  expect([await width('todo'), await width('doing')]).toEqual([260, 260]);
  await pull('todo', 120);
  expect([await width('todo'), await width('doing')]).toEqual([380, 260]);
  await pull('doing', -500);
  expect(await width('doing')).toBe(200);
  await page.reload();
  await expect.poll(() => width('todo')).toBe(380);
  await edge('todo').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => width('todo')).toBe(400);
  await edge('todo').dblclick();
  await expect.poll(() => width('todo')).toBe(260);

  await page.getByRole('button', { name: 'Display' }).click();
  const choice = page.getByRole('dialog', { name: 'Display' }).getByLabel('Section width');
  await expect(choice).toHaveValue('custom');
  await choice.selectOption('Wide');
  await expect.poll(async () => [await width('todo'), await width('doing')]).toEqual([340, 340]);
  await page.keyboard.press('Escape');

  // Another board keeps its own, and a grouped one has a single width.
  await page.getByRole('button', { name: 'Display' }).click();
  await page.getByRole('dialog', { name: 'Display' }).getByLabel('Grouping').selectOption('Priority');
  await page.keyboard.press('Escape');
  await expect(column(page, '4')).toBeVisible();
  const keys = await page.locator('[data-column]').evaluateAll((e) => e.map((c) => c.getAttribute('data-column')!));
  await pull(keys[0]!, -40);
  for (const key of keys) expect(await width(key)).toBe(300);
  // The edge stays under the mouse, although the column before it gets narrower too.
  const before = (await edge(keys[1]!).boundingBox())!.x;
  await pull(keys[1]!, -100);
  expect(await width(keys[1]!)).toBe(250);
  expect((await edge(keys[1]!).boundingBox())!.x).toBeCloseTo(before - 100, 0);
});

test('board: sections are put below each other to save room', async ({ page, open, server }) => {
  await open('#/project/website');
  const layout = (): Promise<string[]> => page.locator('[data-stack]').evaluateAll((all) =>
    all.map((s) => [...s.querySelectorAll('[data-column]')].map((c) => c.getAttribute('data-column')).join('+')));
  const heading = (key: string): Locator => column(page, key).getByRole('heading');
  const box = async (key: string) => (await column(page, key).boundingBox())!;
  await expect.poll(layout).toEqual(['none', 'todo', 'doing', 'done']);

  // Onto the free space of a column. The order stays as it was, only the place changes.
  await drag(page, heading('doing'), column(page, 'todo'), { x: 0.5, y: 0.9 });
  await expect.poll(layout).toEqual(['none', 'todo+doing', 'done']);
  await drag(page, heading('done'), column(page, 'none'), { x: 0.5, y: 0.5 });
  await expect.poll(layout).toEqual(['none+done', 'todo+doing']);
  await expect.poll(() => [...server.state().sections.values()].filter((s) => s.projectId === 'website')
    .sort((a, b) => (a.order < b.order ? -1 : 1)).map((s) => s.id)).toEqual(['done', 'todo', 'doing']);
  expect((await box('doing')).x).toBe((await box('todo')).x);
  expect((await box('doing')).y).toBeGreaterThanOrEqual((await box('todo')).y + (await box('todo')).height);
  await page.reload();
  await expect.poll(layout).toEqual(['none+done', 'todo+doing']);

  // Above, in the middle, and cards between sections of a column.
  await drag(page, heading('done'), heading('doing'), { x: 0.5, y: 0.5 });
  await expect.poll(layout).toEqual(['none', 'todo+done+doing']);
  await drag(page, pill(column(page, 'todo'), 'photos'), pill(column(page, 'doing'), 'redirects'), { x: 0.5, y: 0.9 });
  await expect.poll(() => ids(column(page, 'doing'))).toEqual(['forms', 'forms-spam', 'redirects', 'photos']);

  // In the gap or at the side it gets a column again, also next to the one it is in.
  await drag(page, heading('done'), column(page, 'todo'), { x: 1.07, y: 0.5 });
  await expect.poll(layout).toEqual(['none', 'todo+doing', 'done']);
  const menu = async (key: string, entry: string): Promise<void> => {
    await heading(key).click({ button: 'right' });
    await page.getByRole('menuitem', { name: entry }).click();
  };
  await menu('doing', 'Give its own column');
  await expect.poll(layout).toEqual(['none', 'todo', 'doing', 'done']);
  // The new column is as wide as the section that was there.
  await page.getByRole('separator', { name: 'Width of In progress' }).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await box('doing')).width).toBe(320);
  await menu('done', 'Put below previous section');
  await expect.poll(layout).toEqual(['none', 'todo', 'doing+done']);
  expect([(await box('doing')).width, (await box('done')).width]).toEqual([320, 320]);
});

test('board: in a full column the short sections stay whole and the long one scrolls', async ({ page, open, server }) => {
  for (let i = 0; i < 30; i++) server.run({ type: 'task.add', id: `long-${i}`, title: `Long ${i}`, projectId: 'website', sectionId: 'todo' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await open('#/project/website');
  await drag(page, column(page, 'done').getByRole('heading'), column(page, 'todo').getByRole('heading'), { x: 0.5, y: 0.1 });
  await drag(page, column(page, 'doing').getByRole('heading'), column(page, 'todo'), { x: 0.5, y: 0.9 });
  const hidden = (key: string): Promise<number> =>
    column(page, key).locator('[data-list-window]').evaluate((e) => e.scrollHeight - e.clientHeight);
  await expect(column(page, 'doing').getByRole('button', { name: 'Add task' })).toBeInViewport({ ratio: 1 });
  expect([await hidden('done'), await hidden('doing')]).toEqual([0, 0]);
  expect(await hidden('todo')).toBeGreaterThan(500);
  // The hidden cards of the long one lie under this one, and must not take the drop.
  await drag(page, pill(column(page, 'todo'), 'texts'), pill(column(page, 'doing'), 'forms'), { x: 0.5, y: 0.2 });
  await expect.poll(() => ids(column(page, 'doing'))).toEqual(['texts', 'forms', 'forms-spam', 'redirects']);
});

test('board: tasks without a section have a column only while there are any', async ({ page, open, server }) => {
  await open('#/project/website');
  const keys = (): Promise<(string | null)[]> =>
    page.locator('[data-column]').evaluateAll((all) => all.map((c) => c.getAttribute('data-column')));
  await expect.poll(keys).toEqual(['none', 'todo', 'doing', 'done']);
  await drag(page, pill(column(page, 'none'), 'logo'), column(page, 'todo'), { x: 0.5, y: 0.95 });
  await expect.poll(keys).toEqual(['todo', 'doing', 'done']);
  await drag(page, column(page, 'doing').getByRole('heading'), column(page, 'todo'), { x: 0.05, y: 0.5 });
  await expect.poll(keys).toEqual(['doing', 'todo', 'done']);
  server.run({ type: 'task.move', id: 'logo', projectId: 'website', sectionId: null });
  await expect.poll(keys).toEqual(['none', 'doing', 'todo', 'done']);

  // A board without sections keeps it, as a place to add tasks.
  server.run({ type: 'project.add', id: 'empty', name: 'Empty', view: { layout: 'board' } });
  await open('#/project/empty');
  await expect.poll(keys).toEqual(['none']);
});

test('board: the subtask count shows and hides the subtasks in the card', async ({ page, open, server }) => {
  server.run({ type: 'task.add', id: 'forms-mail', title: 'Read the test mail', parentId: 'forms' });
  await open('#/project/website');
  const doing = column(page, 'doing');
  const count = pill(doing, 'forms').getByRole('button', { name: '0 of 2 subtasks done' });
  await expect(count).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => ids(doing)).toEqual(['forms', 'forms-spam', 'forms-mail', 'redirects']);

  // They slide away instead of just being gone. That is too short to look for from here.
  await page.evaluate(() => {
    new MutationObserver(() => {
      const n = document.querySelectorAll('[data-leaving="fold"]').length;
      if (n > 0) document.body.dataset.slid = String(n);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-leaving'] });
  });
  await count.click();
  await expect(page.locator('body')).toHaveAttribute('data-slid', '2');
  await expect.poll(() => ids(doing)).toEqual(['forms', 'redirects']);
  await expect(count).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => task(server, 'forms').collapsed).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await count.click();
  await expect.poll(() => ids(doing)).toEqual(['forms', 'forms-spam', 'forms-mail', 'redirects']);
  await expect(page.locator('[data-entering]')).toHaveCount(0);

  await page.getByRole('checkbox', { name: 'Complete Try the spam filter' }).click();
  await expect(pill(doing, 'forms').getByRole('button', { name: '1 of 2 subtasks done' })).toBeVisible();
});

test('board: a button for each section opens and shuts all its subtasks', async ({ page, open, server }) => {
  server.run({ type: 'task.add', id: 'redirects-list', title: 'Export the list', parentId: 'redirects' });
  await open('#/project/website');
  const doing = column(page, 'doing');
  await expect.poll(() => ids(doing)).toEqual(['forms', 'forms-spam', 'redirects', 'redirects-list']);
  await doing.getByRole('button', { name: 'Collapse all subtasks' }).click();
  await expect.poll(() => ids(doing)).toEqual(['forms', 'redirects']);
  await expect.poll(() => [task(server, 'forms').collapsed, task(server, 'redirects').collapsed]).toEqual([true, true]);
  await doing.getByRole('button', { name: 'Expand all subtasks' }).click();
  await expect.poll(() => ids(doing)).toEqual(['forms', 'forms-spam', 'redirects', 'redirects-list']);
  await expect(column(page, 'todo').getByRole('button', { name: /all subtasks/ })).toHaveCount(0);
});

test('board: cards stay whole, and subtasks can be dragged out of them', async ({ page, open, server }) => {
  await open('#/project/website');
  const doing = column(page, 'doing');
  // On a subtask of another card: beside that card, not into it.
  await drag(page, pill(column(page, 'todo'), 'photos'), pill(doing, 'forms-spam'), { x: 0.5, y: 0.9 });
  await expect.poll(() => ids(doing)).toEqual(['forms', 'forms-spam', 'photos', 'redirects']);
  expect(task(server, 'photos').parentId).toBeNull();
  await drag(page, pill(doing, 'forms-spam'), column(page, 'todo'), { x: 0.5, y: 0.9 });
  await expect.poll(() => [task(server, 'forms-spam').parentId, task(server, 'forms-spam').sectionId]).toEqual([null, 'todo']);

  // By its count, which is a button. Dragging does not press it.
  server.run({ type: 'task.move', id: 'forms-spam', parentId: 'forms' });
  await drag(page, pill(doing, 'forms').getByRole('button', { name: '0 of 1 subtasks done' }), pill(column(page, 'todo'), 'texts'), { x: 0.5, y: 0.2 });
  await expect.poll(() => ids(column(page, 'todo'))).toEqual(['forms', 'forms-spam', 'texts', 'contrast']);
  expect(task(server, 'forms').collapsed).toBe(false);

  // Where there is no column, nothing happens.
  await drag(page, pill(column(page, 'todo'), 'contrast'), page.getByRole('button', { name: 'Settings' }));
  await page.waitForTimeout(300);
  expect(await ids(column(page, 'todo'))).toEqual(['forms', 'forms-spam', 'texts', 'contrast']);
});

for (const sortBy of ['manual', 'title'] as const) {
  test(`board: a card let go on another one becomes its subtask, sorted by ${sortBy}`, async ({ page, open, server }) => {
    if (sortBy !== 'manual') server.run({ type: 'project.update', id: 'website', fields: { view: { sortBy } } });
    server.run({ type: 'task.update', id: 'forms', fields: { collapsed: true } });
    await open('#/project/website');
    const doing = column(page, 'doing');
    const over = page.locator('[data-task-over]');
    const middle = async (card: Locator): Promise<void> => {
      const box = (await card.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
    };

    // Highlighted in the middle, not at the edge, and not after Escape.
    await middle(pill(column(page, 'todo'), 'photos'));
    await page.mouse.down();
    await middle(pill(doing, 'forms'));
    await expect(over).toHaveAttribute('data-task-id', 'forms');
    await expect(page.locator('[data-drop-line]:visible')).toHaveCount(0);
    const box = (await pill(doing, 'forms').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 4, { steps: 3 });
    await expect(over).toHaveCount(0);
    await middle(pill(doing, 'forms'));
    await expect(over).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(over).toHaveCount(0);
    await page.mouse.up();
    expect(task(server, 'photos').parentId).toBeNull();

    // It goes below the subtasks that are there, which open.
    await drag(page, pill(column(page, 'todo'), 'photos'), pill(doing, 'forms'));
    await expect.poll(() => task(server, 'photos')).toMatchObject({ parentId: 'forms', sectionId: 'doing' });
    await expect.poll(() => ids(doing)).toEqual(sortBy === 'manual' ? ['forms', 'forms-spam', 'photos', 'redirects'] : ['redirects', 'forms', 'photos', 'forms-spam']);
    await expect(over).toHaveCount(0);
    await page.keyboard.press('z');
    await expect.poll(() => task(server, 'photos')).toMatchObject({ parentId: null, sectionId: 'todo' });

    // Its own subtask cannot take it in.
    if (await pill(doing, 'forms-spam').count() === 0) await pill(doing, 'forms').getByRole('button', { name: '0 of 1 subtasks done' }).click();
    await expect(pill(doing, 'forms-spam')).toBeVisible();
    await drag(page, pill(doing, 'forms'), pill(doing, 'forms-spam'));
    await page.waitForTimeout(200);
    expect([task(server, 'forms').parentId, task(server, 'forms-spam').parentId]).toEqual([null, 'forms']);
  });
}

test('board: a person takes in tasks as next steps, but does not go into another card', async ({ page, open, server }) => {
  server.run({ type: 'section.update', id: 'doing', fields: { people: true } });
  await open('#/project/website');
  const doing = column(page, 'doing');
  await drag(page, pill(doing, 'redirects'), pill(doing, 'forms'));
  await page.waitForTimeout(200);
  expect(task(server, 'redirects').parentId).toBeNull();
  await drag(page, pill(column(page, 'todo'), 'photos'), pill(doing, 'redirects'));
  await expect.poll(() => task(server, 'photos').parentId).toBe('redirects');
});

test('board: a subtask dropped in the column it is in stays in its card', async ({ page, open, server }) => {
  server.run({ type: 'project.update', id: 'website', fields: { view: { sortBy: 'title' } } });
  await open('#/project/website');
  await drag(page, pill(column(page, 'doing'), 'forms-spam'), column(page, 'doing'), { x: 0.5, y: 0.9 });
  await page.waitForTimeout(300);
  expect(task(server, 'forms-spam').parentId).toBe('forms');
});

test('board: with grouping, another column sets the value', async ({ page, open, server }) => {
  server.run({ type: 'project.update', id: 'website', fields: { view: { groupBy: 'priority' } } });
  await open('#/project/website');
  await drag(page, pill(column(page, '4'), 'logo'), column(page, '3'));
  await expect.poll(() => task(server, 'logo').priority).toBe(3);
  await expect(pill(column(page, '3'), 'logo')).toBeVisible();
});

test('calendar layout: only this project, adding keeps the project', async ({ page, open, server }) => {
  await open('#/project/trip');
  await expect(pill(day(page, '2026-03-27'), 'flight')).toBeVisible();
  await expect(pill(page, 'dentist')).toHaveCount(0);
  await day(page, '2026-03-18').click({ position: { x: 40, y: 70 } });
  await page.keyboard.type('Buy sun cream');
  await page.keyboard.press('Enter');
  await expect.poll(() => [...server.state().tasks.values()].find((t) => t.title === 'Buy sun cream'))
    .toMatchObject({ projectId: 'trip', due: { date: '2026-03-18' } });
});

test('unknown and archived projects', async ({ page, open, server }) => {
  await open('#/project/nothing');
  await expect(page.getByText('This project does not exist any more')).toBeVisible();
  await open('#/project/old');
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => server.state().projects.get('old')!.archivedAt).toBeNull();
});

test('an empty project can get its first task in every layout and grouping', async ({ page, open, server }) => {
  server.run({ type: 'project.add', id: 'new', name: 'New one', view: { groupBy: 'priority' } });
  await open('#/project/new');
  await expect(page.getByText('No tasks here yet')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Add task' }).click();
  await page.keyboard.type('First');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Priority 4' })).toBeVisible();
  await expect.poll(() => [...server.state().tasks.values()].find((t) => t.title === 'First')?.projectId).toBe('new');
  await page.keyboard.press('Escape');
  server.run({ type: 'project.update', id: 'new', fields: { view: { layout: 'board', filterPriority: [1] } } });
  await expect(page.getByText('No tasks match the filters')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByText('First')).toBeVisible();
});

// ---------- Phone ----------

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  test('the weeks scroll under the finger, and a held task goes along', async ({ page, open, server }) => {
    await open('#/upcoming');
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0): Promise<unknown> =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const weeks = (await page.locator('[data-weeks]').boundingBox())!;
    await cdp.send('Input.synthesizeScrollGesture', { x: 200, y: Math.round(weeks.y + weeks.height - 30), yDistance: -Math.round(weeks.height - 60) });
    await expect.poll(() => topDay(page)).not.toBe('2026-03-08');
    await page.getByRole('button', { name: 'Today' }).tap();
    await expect.poll(() => topDay(page)).toBe('2026-03-08');

    const start = (await pill(day(page, '2026-03-27'), 'flight').boundingBox())!;
    await touch('touchStart', start.x + 20, start.y + 10);
    await page.waitForTimeout(400);
    const bottom = weeks.y + weeks.height - 6;
    for (let i = 1; i <= 8; i++) await touch('touchMove', 200, start.y + (bottom - start.y) * (i / 8));
    await expect(title(page, 'April 2026')).toHaveCount(1);
    for (let i = 0; i <= 2; i++) await touch('touchMove', 200 + i, weeks.y + weeks.height / 2);
    await touch('touchEnd');
    await expect.poll(() => task(server, 'flight').due!.date.slice(0, 7)).toMatch(/2026-0[45]/);
  });

  test('a task held in the sheet of a day is dragged to another day', async ({ page, open, server }) => {
    await open('#/upcoming');
    await day(page, '2026-03-11').tap({ position: { x: 20, y: 70 } });
    const sheet = page.getByRole('dialog', { name: 'Wednesday, March 11' });
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0): Promise<unknown> =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const start = (await pill(sheet, 'plants').boundingBox())!;
    await touch('touchStart', start.x + 80, start.y + 20);
    await page.waitForTimeout(400);
    const end = (await day(page, '2026-03-18').boundingBox())!;
    for (let i = 0; i <= 5; i++) await touch('touchMove', end.x + end.width / 2 + i, end.y + end.height / 2);
    await expect(sheet).toBeHidden();
    await touch('touchEnd');
    await expect.poll(() => task(server, 'plants').due!.date.slice(0, 10)).toBe('2026-03-18');
    await expect(sheet).toHaveCount(0);
  });

  test('a day opens as a sheet, and nothing is wider than the screen', async ({ page, open }) => {
    await open('#/upcoming');
    await day(page, '2026-03-18').tap({ position: { x: 20, y: 70 } });
    const sheet = page.getByRole('dialog', { name: 'Wednesday, March 18' });
    await expect(sheet.getByText('Nothing planned')).toBeVisible();
    await sheet.getByRole('button', { name: 'Add task' }).tap();
    await expect(page.getByRole('dialog', { name: 'Add task' })).toBeVisible();
    for (const hash of ['#/home', '#/upcoming', '#/project/work', '#/project/website']) {
      await page.goto(`${page.url().split('#')[0]}${hash}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
  });
});

// ---------- Size ----------

const big = new SeedBuilder();
big.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
for (let i = 0; i < 600; i++) {
  big.run({ type: 'task.add', title: `Task ${i}`, projectId: 'inbox', due: big.day(i % 40), priority: ((i % 4) + 1) as Task['priority'] });
}

test.describe('with 600 tasks', () => {
  test.use({ seed: big.seed });
  test('the month stays readable and quick', async ({ page, open }) => {
    await open('#/upcoming');
    await expect(day(page, '2026-03-11').getByRole('button', { name: /^\d+ more/ })).toBeVisible();
    const start = Date.now();
    await page.getByRole('button', { name: 'Next month' }).click();
    await expect(day(page, addDays('2026-03-11', 39)).locator('[data-task-id]').first()).toBeVisible();
    expect(Date.now() - start).toBeLessThan(1500);
  });
});
