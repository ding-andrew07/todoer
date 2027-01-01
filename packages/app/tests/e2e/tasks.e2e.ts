import type { Locator, Page } from '@playwright/test';
import { REMINDERS } from '../../src/features.ts';
import { expect, test } from './helpers.ts';

const row = (page: Page | Locator, text: string): Locator => page.locator('[data-task-id]').filter({ hasText: text });
const byId = (page: Page | Locator, id: string): Locator => page.locator(`[data-task-id="${id}"]`);
const idsIn = (page: Page | Locator): Promise<string[]> =>
  page.locator('main [data-task-id]:not([data-leaving])').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.taskId!));
const toast = (page: Page): Locator => page.getByRole('status', { name: 'Notifications' });

/** Drags with the mouse from a row to a point given relative to another element. */
async function drag(page: Page, from: Locator, to: Locator, { x = 200, below = false, drop = true } = {}): Promise<void> {
  const a = (await from.boundingBox())!;
  await page.mouse.move(a.x + 200, a.y + 20);
  await page.mouse.down();
  await page.mouse.move(a.x + 200, a.y + 30, { steps: 3 });
  const b = (await to.boundingBox())!;
  await page.mouse.move(b.x + x, b.y + (below ? b.height - 5 : 5), { steps: 6 });
  if (drop) await page.mouse.up();
}

test('rows show dates, alerts, deadline and subtasks', async ({ page, open }) => {
  await open('#/project/work');
  await expect(byId(page, 'dentist')).toContainText('Today 3:00 PM');
  await expect(byId(page, 'dentist').getByLabel('Has an alert')).toBeVisible();
  await expect(byId(page, 'badge')).toContainText('Mar 8');
  await expect(byId(page, 'survey')).toContainText('In 6 days');
  await expect(byId(page, 'review')).toContainText('0/3');
  await expect(byId(page, 'review-numbers')).toContainText('1/2');
  await expect(byId(page, 'standup').getByLabel('Repeats')).toBeVisible();
  const color = (id: string, text: string): Promise<string> =>
    byId(page, id).getByText(text).evaluate((e) => getComputedStyle(e).color);
  expect(await color('dentist', 'Today')).toBe('rgb(37, 184, 76)');
  expect(await color('badge', 'Mar 8')).toBe('rgb(255, 112, 102)');
  expect(await color('review', 'Tomorrow')).toBe('rgb(255, 154, 20)');
});

test('completing fades the row out with its subtasks, and Undo puts it back in place', async ({ page, open, server }) => {
  await open('#/project/work');
  const before = await idsIn(page);
  await page.getByRole('checkbox', { name: 'Complete Quarterly review' }).click();
  await expect(page.locator('[data-task-id="review"][data-leaving]')).toHaveCount(1);
  await expect(byId(page, 'review')).toHaveCount(0);
  await expect(byId(page, 'review-room')).toHaveCount(0);
  await expect.poll(() => server.state().tasks.get('review-room')?.completedAt).toBeTruthy();
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(byId(page, 'review-room')).toBeVisible();
  expect(await idsIn(page)).toEqual(before);
});

test('folding, sections and their counts', async ({ page, open, server }) => {
  await open('#/project/work');
  await page.getByRole('button', { name: 'Subtasks of Quarterly review' }).click();
  await expect(byId(page, 'review-room')).toHaveCount(0);
  await expect.poll(() => server.state().tasks.get('review')?.collapsed).toBe(true);
  // The count does the same as the arrow.
  const count = page.getByRole('button', { name: '0 of 3 subtasks done' });
  await count.click();
  await expect(byId(page, 'review-room')).toBeVisible();
  await expect(count).toHaveAttribute('aria-expanded', 'true');
  await count.click();
  await expect(byId(page, 'review-room')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tasks in Someday' }).click();
  await expect(byId(page, 'course')).toBeVisible();
  await expect.poll(() => server.state().sections.get('someday')?.collapsed).toBe(false);
});

test('hover shows edit, date and more; the date is set from there', async ({ page, open, server }) => {
  await open('#/project/home');
  await byId(page, 'knives').hover();
  await byId(page, 'knives').getByRole('button', { name: 'Set date' }).click();
  await page.getByRole('dialog', { name: 'Date' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await expect.poll(() => server.state().tasks.get('knives')?.due?.date).toBe('2026-03-12');
  await expect(byId(page, 'knives')).toContainText('Tomorrow');
});

test('the right-click menu', async ({ page, open, server, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open('#/project/home');
  const menu = page.getByRole('menu');
  const pick = async (id: string, name: string): Promise<void> => {
    await byId(page, id).click({ button: 'right' });
    await menu.getByRole(/^(Priority|Keep|Today)/.test(name) ? 'menuitemradio' : 'menuitem', { name, exact: true }).click();
  };
  await pick('knives', 'Priority 1');
  await expect.poll(() => server.state().tasks.get('knives')?.priority).toBe(1);
  await pick('knives', 'Today');
  await expect.poll(() => server.state().tasks.get('knives')?.due?.date).toBe('2026-03-11');
  // A repeating task keeps its time and rule.
  await pick('bins', 'Today');
  await expect.poll(() => server.state().tasks.get('bins')?.due).toMatchObject({ date: '2026-03-11T19:00', recurring: true });
  if (REMINDERS) {
    await pick('knives', 'Keep as reminder');
    await expect.poll(() => server.state().tasks.get('knives')?.reminder).toBe(true);
  }
  await pick('knives', 'Copy link');
  await expect(toast(page)).toContainText('Link copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/#\/task\/knives$/);
  await pick('knives', 'Duplicate');
  await expect(row(page, 'Sharpen the knives')).toHaveCount(2);
  await pick('oven', 'Move to');
  await page.getByRole('dialog', { name: 'Move to' }).getByRole('combobox').fill('some');
  await page.keyboard.press('Enter');
  await expect.poll(() => server.state().tasks.get('oven')).toMatchObject({ projectId: 'work', sectionId: 'someday' });
  await expect(toast(page)).toContainText('Work / Someday');
  await pick('knives', 'Delete');
  await expect.poll(() => server.state().tasks.get('knives')?.deleted).toBe(true);
});

test('add above and below, and edit in place', async ({ page, open }) => {
  await open('#/project/home');
  const titles = (): Promise<string[]> => page.getByRole('region', { name: 'Kitchen' }).locator('[data-task-id]')
    .evaluateAll((all) => all.map((e) => e.querySelector('[class*="title"]')!.textContent));
  await byId(page, 'oven').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add below' }).click();
  await expect(page.getByRole('textbox', { name: 'Task name' })).toBeFocused();
  await page.keyboard.type('First');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  await expect.poll(titles).toEqual(['Change the water filter', 'Clean the oven', 'First', 'Second', 'Sharpen the knives']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Task name' })).toHaveCount(0);
  await expect(byId(page, 'oven')).toBeFocused();

  await byId(page, 'filter').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add above' }).click();
  await page.keyboard.type('Zero');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect.poll(titles).toEqual(['Zero', 'Change the water filter', 'Clean the oven', 'First', 'Second', 'Sharpen the knives']);

  await byId(page, 'knives').hover();
  await page.keyboard.press('Control+e');
  const field = page.getByRole('textbox', { name: 'Task name' });
  await expect(field).toHaveValue('Sharpen the knives');
  await field.fill('Sharpen two knives');
  await page.keyboard.press('Enter');
  await expect(byId(page, 'knives')).toContainText('Sharpen two knives');
});

test('A and Shift+A add at the bottom and the top', async ({ page, open }) => {
  await open('#/project/home');
  await expect(byId(page, 'plants')).toBeVisible();
  await page.keyboard.press('a');
  await page.keyboard.type('Last one');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+A');
  await page.keyboard.type('Top one');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  const first = page.locator('[data-group="none"] [data-task-id]');
  await expect(first.first()).toContainText('Top one');
  await expect(first.last()).toContainText('Last one');
});

test('the keyboard: focus, date, priority, deadline, indent, fold, complete, delete', async ({ page, open, server }) => {
  await open('#/project/home');
  const task = (id: string) => server.state().tasks.get(id);
  await expect(byId(page, 'plants')).toBeVisible();
  await page.keyboard.press('j');
  await expect(byId(page, 'plants')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('j');
  await page.keyboard.press('k');
  await expect(byId(page, 'bins')).toBeFocused();

  await page.keyboard.press('Control+]');
  await expect.poll(() => task('bins')?.parentId).toBe('plants');
  await expect(byId(page, 'bins')).toBeFocused();
  await page.keyboard.press('k');
  await page.keyboard.press('Shift+E');
  await expect(byId(page, 'bins')).toHaveCount(0);
  await page.keyboard.press('Shift+E');
  await page.keyboard.press('j');
  await page.keyboard.press('Control+[');
  await expect.poll(() => task('bins')?.parentId).toBeNull();

  await page.keyboard.press('y');
  await page.keyboard.press('2');
  await expect.poll(() => task('bins')?.priority).toBe(2);
  await expect(byId(page, 'bins')).toBeFocused();
  await page.keyboard.press('Shift+T');
  await expect.poll(() => task('bins')?.due).toBeNull();
  await page.keyboard.press('t');
  await expect(page.getByRole('dialog', { name: 'Date' })).toBeVisible();
  await page.keyboard.type('friday');
  await page.keyboard.press('Enter');
  await expect.poll(() => task('bins')?.due?.date).toBe('2026-03-13');
  await page.keyboard.press('d');
  await expect.poll(() => task('bins')).toMatchObject({ due: null, deadline: '2026-03-13' });
  // Another date leaves it a deadline.
  await page.keyboard.press('t');
  await page.getByRole('dialog', { name: 'Deadline' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await expect.poll(() => task('bins')).toMatchObject({ due: null, deadline: '2026-03-12' });
  await page.keyboard.press('d');
  await expect.poll(() => task('bins')).toMatchObject({ due: { date: '2026-03-12' }, deadline: null });
  await page.keyboard.press('v');
  await expect(page.getByRole('dialog', { name: 'Move to' })).toBeVisible();
  await page.keyboard.press('Escape');

  await expect(byId(page, 'bins')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Put out the bins' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(byId(page, 'bins')).toBeFocused();
  await page.keyboard.press('e');
  await expect.poll(() => task('bins')?.completedAt).toBeTruthy();
  // The next row takes over, so the keys go on from there.
  await expect(page.locator('[data-task-id]:focus')).toHaveCount(1);
  const next = await page.locator('[data-task-id]:focus').getAttribute('data-task-id');
  await page.keyboard.press('Shift+Delete');
  await expect.poll(() => task(next!)?.deleted).toBe(true);
});

test('selecting several: click, X, range, all; the toolbar acts on all of them', async ({ page, open, server }) => {
  await open('#/project/home');
  const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
  await byId(page, 'plants').click({ modifiers: ['ControlOrMeta'] });
  await byId(page, 'oven').hover();
  await page.keyboard.press('x');
  await expect(bar).toContainText('2 selected');
  await bar.getByRole('button', { name: 'Priority' }).click();
  await page.keyboard.press('1');
  await expect.poll(() => ['plants', 'oven'].map((id) => server.state().tasks.get(id)?.priority)).toEqual([1, 1]);
  await expect(bar).toContainText('2 selected');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);

  await byId(page, 'plants').click({ modifiers: ['ControlOrMeta'] });
  await byId(page, 'oven').click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('7 selected');
  // The menu of a selected row is for all of them.
  await byId(page, 'filter').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Menu for 7 tasks' })).toBeVisible();
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: 'Move to' }).click();
  await page.getByRole('dialog', { name: 'Move to' }).getByRole('option', { name: /Spanish course/ }).click();
  await expect(toast(page)).toContainText('7 tasks moved to Spanish course');
  await expect(bar).toHaveCount(0);
  await expect.poll(() => server.state().tasks.get('filter')?.projectId).toBe('study');

  await page.keyboard.press('Control+a');
  await expect(bar).toContainText('selected');
  await bar.getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('main [data-task-id]')).toHaveCount(0);
  await page.keyboard.press('z');
  await expect(byId(page, 'knives')).toBeVisible();
});

test('a date for several tasks leaves their times and repeat rules alone', async ({ page, open, server }) => {
  await open('#/project/work');
  const due = (id: string) => server.state().tasks.get(id)?.due;
  const [rule, tomorrow] = [due('standup')!, due('review')!.date.slice(0, 10)];
  await byId(page, 'invoice').click({ modifiers: ['ControlOrMeta'] });
  await byId(page, 'badge').click({ modifiers: ['ControlOrMeta'] });
  await byId(page, 'standup').click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('toolbar', { name: 'Selected tasks' }).getByRole('button', { name: 'Date' }).click();
  await page.getByRole('dialog', { name: 'Date' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await expect.poll(() => due('invoice')?.date).toBe(`${tomorrow}T09:00`);
  expect(due('badge')?.date).toBe(tomorrow);
  expect(due('standup')).toMatchObject({ date: `${tomorrow}T09:30`, recurring: true, string: rule.string });
});

test('dragging reorders, nests, and moves between sections', async ({ page, open, server }) => {
  await open('#/project/home');
  const task = (id: string) => server.state().tasks.get(id);
  await drag(page, byId(page, 'knives'), byId(page, 'filter'));
  await expect.poll(async () => (await idsIn(page)).filter((id) => ['filter', 'oven', 'knives'].includes(id))).toEqual(['knives', 'filter', 'oven']);

  // Below the oven and one step to the right: a subtask of it.
  await drag(page, byId(page, 'knives'), byId(page, 'oven'), { x: 232, below: true });
  await expect.poll(() => task('knives')?.parentId).toBe('oven');
  await expect(byId(page, 'knives')).toHaveAttribute('aria-level', '2');

  await drag(page, byId(page, 'oven'), byId(page, 'tomatoes'), { below: true });
  await expect.poll(() => task('oven')?.sectionId).toBe('garden');
  expect(task('knives')).toMatchObject({ sectionId: 'garden', parentId: 'oven' });
  // A drag is not a click.
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await drag(page, byId(page, 'filter'), byId(page, 'plants'), { drop: false });
  await expect(page.locator('[data-drop-line]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('[data-drop-line]')).toHaveCount(0);
  expect(task('filter')?.sectionId).toBe('kitchen');
});

test('dragging onto a project in the sidebar', async ({ page, open, server }) => {
  await open('#/project/home');
  await byId(page, 'plants').click({ modifiers: ['ControlOrMeta'] });
  await byId(page, 'bins').click({ modifiers: ['ControlOrMeta'] });
  const target = page.getByRole('region', { name: 'Projects' }).locator('[data-project-drop="study"]');
  await drag(page, byId(page, 'bins'), target, { x: 60, drop: false });
  await expect(target).toHaveAttribute('data-task-over', '');
  await page.mouse.up();
  await expect.poll(() => ['plants', 'bins'].map((id) => server.state().tasks.get(id)?.projectId)).toEqual(['study', 'study']);
  await expect(toast(page)).toContainText('2 tasks moved to Spanish course');
  await expect(page).toHaveURL(/project\/home$/);
});

test('reminders on Home are reordered by dragging', async ({ page, open }) => {
  test.skip(!REMINDERS, 'Reminders are turned off');
  await open('#/home');
  const list = page.getByRole('group', { name: 'Reminders' });
  const ids = (): Promise<string[]> => list.locator('[data-task-id]').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.taskId!));
  expect(await ids()).toEqual(['passport', 'neighbor', 'warranty']);
  await byId(list, 'warranty').scrollIntoViewIfNeeded();
  await drag(page, byId(list, 'warranty'), byId(list, 'passport'));
  await expect.poll(ids).toEqual(['warranty', 'passport', 'neighbor']);
});

test('the task dialog: text, fields, subtasks, previous and next', async ({ page, open, server }) => {
  await open('#/project/home');
  const task = (id: string) => server.state().tasks.get(id);
  await byId(page, 'oven').getByText('Clean the oven').click();
  const dialog = page.getByRole('dialog', { name: 'Clean the' });
  await dialog.getByRole('textbox', { name: 'Task name' }).fill('Clean the big oven');
  await page.keyboard.press('Enter');
  await expect.poll(() => task('oven')?.title).toBe('Clean the big oven');
  await dialog.getByRole('textbox', { name: 'Description' }).fill('With **soda**');
  await dialog.getByRole('button', { name: /^Priority/ }).click();
  await expect.poll(() => task('oven')?.description).toBe('With **soda**');
  await page.keyboard.press('4');
  await expect.poll(() => task('oven')?.priority).toBe(4);
  await dialog.getByRole('textbox', { name: 'Task name' }).fill('Clean the big oven !!2');
  await page.keyboard.press('Enter');
  await expect.poll(() => task('oven')).toMatchObject({ title: 'Clean the big oven', priority: 2 });
  await dialog.getByRole('textbox', { name: 'Task name' }).fill('!!1');
  await page.keyboard.press('Enter');
  await expect.poll(() => task('oven')).toMatchObject({ title: 'Clean the big oven', priority: 1 });
  await dialog.getByRole('textbox', { name: 'Task name' }).fill('Not this');
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('textbox', { name: 'Task name' })).toHaveValue('Clean the big oven');

  if (REMINDERS) {
    await dialog.getByRole('switch', { name: /Keep as reminder/ }).click();
    await expect.poll(() => task('oven')).toMatchObject({ reminder: true, due: null });
    await expect(dialog.getByRole('button', { name: /^Date/ })).toHaveCount(0);
  }
  const deadline = dialog.getByRole('switch', { name: /^Deadline/ });
  if (task('oven')?.due) await dialog.getByRole('button', { name: 'Remove date' }).click();
  // Without a date it asks for one.
  await deadline.click();
  await page.getByRole('dialog', { name: 'Deadline' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await expect.poll(() => task('oven')).toMatchObject({ due: null, deadline: '2026-03-12' });
  await expect(deadline).toBeChecked();
  // A time typed into the title goes to the deadline, or to the date while the toggle is off.
  const name = dialog.getByRole('textbox', { name: 'Task name' });
  await name.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' 5pm');
  await expect(dialog.locator('mark')).toHaveText(['5pm']);
  await page.keyboard.press('Enter');
  await expect.poll(() => task('oven')).toMatchObject({ title: 'Clean the big oven', due: null, deadline: '2026-03-12T17:00' });
  await deadline.click();
  await expect.poll(() => task('oven')).toMatchObject({ due: { date: '2026-03-12T17:00' }, deadline: null });
  await name.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' friday 8am');
  await page.keyboard.press('Enter');
  await expect.poll(() => task('oven')).toMatchObject({ title: 'Clean the big oven', due: { date: '2026-03-13T08:00' }, deadline: null });
  // A click on the marked words leaves them as text.
  await name.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' monday');
  const mark = (await dialog.locator('mark').boundingBox())!;
  await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
  await expect(dialog.locator('mark')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect.poll(() => task('oven')).toMatchObject({ title: 'Clean the big oven monday', due: { date: '2026-03-13T08:00' } });

  await dialog.getByRole('button', { name: 'Add subtask' }).click();
  for (const title of ['Racks', 'Door']) {
    await page.keyboard.type(title);
    await page.keyboard.press('Enter');
  }
  await page.keyboard.press('Escape');
  await expect(dialog.locator('[data-task-id]')).toHaveText([/Racks/, /Door/]);
  await dialog.getByRole('checkbox', { name: 'Complete Racks' }).click();
  await expect(dialog.getByRole('heading', { name: 'Subtasks' })).toContainText('1/2');

  await dialog.getByRole('button', { name: 'Next task' }).click();
  await expect(page.getByRole('dialog', { name: 'Sharpen the knives' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Previous task' }).click();
  await expect(dialog).toBeVisible();
  // Text is saved even when the dialog closes around it.
  await dialog.getByRole('textbox', { name: 'Task name' }).fill('Oven done');
  await page.mouse.click(5, 5);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => task('oven')?.title).toBe('Oven done');
  await expect(page).toHaveURL(/project\/home$/);
});

test('closing the dialog asks before a half-typed subtask is lost', async ({ page, open }) => {
  await open('#/project/home');
  await byId(page, 'oven').getByText('Clean the oven').click();
  const dialog = page.getByRole('dialog', { name: 'Clean the oven' });
  await dialog.getByRole('button', { name: 'Add subtask' }).click();
  await page.keyboard.type('Half a');
  await dialog.getByRole('button', { name: 'Close' }).click();
  const ask = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog.locator('[data-editor] textarea').first()).toHaveValue('Half a');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await ask.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('deleting from the dialog closes it', async ({ page, open, server }) => {
  await open('#/project/home');
  await byId(page, 'knives').getByText('Sharpen').click();
  await page.keyboard.press('Shift+Delete');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => server.state().tasks.get('knives')?.deleted).toBe(true);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(byId(page, 'knives')).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  const swipe = async (page: Page, row: Locator, dx: number): Promise<void> => {
    const box = (await row.boundingBox())!;
    const session = await page.context().newCDPSession(page);
    const at = (x: number) => [{ x, y: box.y + 20 }];
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(190) });
    for (const part of [0.3, 0.6, 1]) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(190 + dx * part) });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  test('swiping in Upcoming on Home sets a date, but completes nothing', async ({ page, open, server }) => {
    await open('#/home');
    const row = page.getByRole('region', { name: 'Upcoming' }).locator('[data-task-id]').first();
    await row.scrollIntoViewIfNeeded();
    const id = (await row.getAttribute('data-task-id'))!;
    await swipe(page, row, 130);
    // The other way still works, and shows that the first swipe was taken in.
    await swipe(page, row, -130);
    await expect(page.getByRole('dialog', { name: 'Date' })).toBeVisible();
    expect(server.state().tasks.get(id)?.completedAt).toBeNull();
  });

  test('swiping completes or sets a date, and tapping opens', async ({ page, open, server }) => {
    await open('#/project/home');
    await expect(byId(page, 'knives')).toBeVisible();
    await swipe(page, byId(page, 'knives'), 40);
    await swipe(page, byId(page, 'knives'), 130);
    await expect.poll(() => server.state().tasks.get('knives')?.completedAt).toBeTruthy();
    await swipe(page, byId(page, 'oven'), -130);
    await page.getByRole('dialog', { name: 'Date' }).getByRole('button', { name: /^Tomorrow/ }).tap();
    await expect.poll(() => server.state().tasks.get('oven')?.due?.date).toBe('2026-03-12');
    await byId(page, 'oven').tap();
    await expect(page.getByRole('dialog', { name: 'Clean the oven' })).toBeVisible();
  });

  test('holding a row drags it', async ({ page, open, server }) => {
    await open('#/project/home');
    const from = (await byId(page, 'knives').boundingBox())!;
    const to = (await byId(page, 'filter').boundingBox())!;
    const session = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove', y: number) => session.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x: 190, y }] });
    await touch('touchStart', from.y + 20);
    await page.waitForTimeout(400);
    for (const part of [0.1, 0.5, 1]) await touch('touchMove', from.y + 20 + (to.y + 4 - from.y - 20) * part);
    await expect(page.locator('[data-drop-line]')).toBeVisible();
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => (server.state().tasks.get('knives')!.order < server.state().tasks.get('filter')!.order)).toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
