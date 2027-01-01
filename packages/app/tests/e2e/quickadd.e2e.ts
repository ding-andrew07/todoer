import type { Locator, Page } from '@playwright/test';
import { REMINDERS } from '../../src/features.ts';
import { emptySeed, expect, SeedBuilder, test } from './helpers.ts';
import type { TestServer } from './helpers.ts';

const dialogOf = (page: Page, name = 'Add task'): Locator => page.getByRole('dialog', { name, exact: true });
const titleOf = (box: Locator): Locator => box.getByRole('textbox', { name: 'Task name' });
const marks = (box: Locator): Locator => box.locator('mark');
const saved = (server: TestServer, title: string) => [...server.state().tasks.values()].find((t) => t.title === title && !t.deleted);

async function quickAdd(page: Page, open: (hash?: string) => Promise<void>, hash = '#/inbox'): Promise<Locator> {
  await open(hash);
  await page.keyboard.press('q');
  await expect(titleOf(dialogOf(page))).toBeFocused();
  return dialogOf(page);
}
/** Clicks one of the highlighted words. */
async function clickMark(page: Page, mark: Locator): Promise<void> {
  const box = (await mark.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test('recognizes everything while typing and saves it', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Send offer tomorrow p2 5pm !1 hour before');
  await expect(marks(box)).toHaveText(['tomorrow', 'p2', '5pm', '!1 hour before']);
  await expect(box.getByRole('button', { name: 'Date: Tomorrow 5:00 PM' })).toBeVisible();
  await expect(box.getByRole('button', { name: 'Priority: P2' })).toBeVisible();
  await expect(box.getByRole('button', { name: 'Alert: 1 hour before' })).toBeVisible();
  await box.getByRole('textbox', { name: 'Description' }).fill('Line one\nLine two');
  await page.keyboard.press('Control+Enter');
  await expect(box).toHaveCount(0);
  await expect(page.getByText('Task added to Uncategorized')).toBeVisible();
  await expect.poll(() => saved(server, 'Send offer')).toMatchObject({
    description: 'Line one\nLine two', priority: 2, due: { date: '2026-03-12T17:00' }, deadline: null, projectId: 'inbox',
    alerts: [{ type: 'relative', minutesBefore: 60, id: expect.stringMatching(/.+/) }],
  });
});

test('clicking a highlight makes it plain text, one word at a time', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Plan tomorrow 5pm p1');
  await expect(marks(box)).toHaveText(['tomorrow 5pm', 'p1']);
  await clickMark(page, marks(box).first());
  await expect(marks(box)).toHaveText(['p1']);
  await expect(box.getByRole('button', { name: 'Date', exact: true })).toBeVisible();
  // It stays plain while the text before it changes.
  await page.keyboard.press('Home');
  await page.keyboard.type('Really ');
  await expect(marks(box)).toHaveText(['p1']);
  await page.keyboard.press('Enter');
  await expect.poll(() => saved(server, 'Really Plan tomorrow 5pm')).toMatchObject({ due: null, priority: 1, alerts: [] });
});

test('the highlights lie under their words, also over several lines', async ({ page, open }) => {
  const box = await quickAdd(page, open);
  const field = titleOf(box);
  const filler = 'Some rather long words that wrap around, WAVE to the office fi ffl again and ';
  await field.fill(`${filler}${filler}tomorrow then ${filler}p1 and more`);
  const text = await field.inputValue();
  await expect(marks(box)).toHaveCount(2);
  // Pressing the mouse at the left edge of a highlight must put the caret right before its word.
  for (const [i, word] of ['tomorrow', 'p1'].entries()) {
    const rect = (await marks(box).nth(i).boundingBox())!;
    await page.mouse.move(rect.x + 1, rect.y + rect.height / 2);
    await page.mouse.down();
    expect(await field.evaluate((f: HTMLTextAreaElement) => f.selectionStart)).toBe(text.indexOf(word));
    await page.mouse.move(rect.x + 1, rect.y + 200);
    await page.mouse.up();
  }
  expect(await field.evaluate((f) => f.scrollHeight - f.clientHeight)).toBeLessThanOrEqual(0);
});

test('caret, selection, undo and paste stay the browser\'s own', async ({ page, open, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const box = await quickAdd(page, open);
  const field = titleOf(box);
  await page.keyboard.type('Buy milk p1');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type(' today');
  await expect(field).toHaveValue('Buy milk today p1');
  expect(await field.evaluate((f: HTMLTextAreaElement) => f.selectionStart)).toBe(14);
  await page.keyboard.press('Shift+Control+ArrowLeft');
  await page.keyboard.type('monday');
  await expect(marks(box)).toHaveText(['monday', 'p1']);
  // One step per run of typing; a new highlight also starts one.
  for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
  await expect(field).toHaveValue('Buy milk today p1');
  for (let i = 0; i < 2; i++) await page.keyboard.press('Control+y');
  await expect(marks(box)).toHaveText(['monday', 'p1']);

  await page.evaluate(() => navigator.clipboard.writeText('  eggs\r\nand bread\n'));
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
  await page.getByRole('dialog', { name: 'Add 2 tasks?' }).getByRole('button', { name: 'As one task' }).click();
  await expect(field).toHaveValue('eggs and bread');
  await page.keyboard.press('Control+z');
  await expect(field).toHaveValue('Buy milk monday p1');
  const description = box.getByRole('textbox', { name: 'Description' });
  await description.click();
  await page.keyboard.type('some words');
  await page.keyboard.press('Control+z');
  await expect(description).toHaveValue('');
});

test('a pasted list becomes several tasks, in one step for Undo', async ({ page, open, server, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await quickAdd(page, open);
  await page.evaluate(() => navigator.clipboard.writeText('- eggs tomorrow\n- milk p1\n\n- [ ] bread #Household\n'));
  await page.keyboard.type('Buy ');
  await page.keyboard.press('Control+v');
  await expect(page.getByRole('dialog', { name: 'Add 3 tasks?' })).toContainText('You pasted 3 lines');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const added = () => [...server.state().tasks.values()].filter((t) => !t.deleted && ['Buy eggs', 'milk', 'bread'].includes(t.title));
  await expect.poll(() => added().length).toBe(3);
  expect(added().find((t) => t.title === 'Buy eggs')?.due?.date).toBe('2026-03-12');
  expect(added().find((t) => t.title === 'bread')?.projectId).toBe('home');
  const toast = page.getByRole('status', { name: 'Notifications' });
  await expect(toast).toContainText('3 tasks added');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => added().length).toBe(0);
});

test('the toggle makes typed dates the deadline', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  const toggle = box.getByRole('switch', { name: 'Deadline' });
  await page.keyboard.type('Hand in essay tomorrow');
  await expect(toggle).not.toBeChecked();
  await expect(box.getByRole('button', { name: 'Date: Tomorrow' })).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(titleOf(box)).toBeFocused();
  await page.keyboard.type(' 5pm');
  await expect(box.getByRole('button', { name: 'Deadline: Tomorrow 5:00 PM' })).toBeVisible();
  await expect(box.getByRole('button', { name: 'Alert: 30 min before deadline' })).toBeVisible();
  await expect(box.getByRole('button', { name: /^Date/ })).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect.poll(() => saved(server, 'Hand in essay')).toMatchObject({ due: null, deadline: '2026-03-12T17:00', alerts: [{ type: 'deadline', minutesBefore: 30 }] });
  // The next task is a normal one again, and a repeating one cannot be a deadline.
  await page.keyboard.press('q');
  await expect(toggle).not.toBeChecked();
  await page.keyboard.type('Water plants every day');
  await expect(toggle).toBeDisabled();
});

test('a time typed after picking a day goes to that day', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await box.getByRole('button', { name: 'Date', exact: true }).click();
  await page.getByRole('dialog', { name: 'Date' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await page.keyboard.type('Call Ana 3pm');
  await expect(marks(box)).toHaveText(['3pm']);
  await page.keyboard.press('Enter');
  await expect.poll(() => saved(server, 'Call Ana')?.due?.date).toBe('2026-03-12T15:00');
});

test('an alert before the deadline, by the picker and typed', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Pay the tax {mar 20}');
  await box.getByRole('button', { name: 'Alert', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Alerts' });
  await expect(picker.getByRole('group', { name: 'Before the task' })).toHaveCount(0);
  await picker.getByRole('group', { name: 'Before the deadline' }).getByRole('button', { name: /^1 day before deadline/ }).click();
  await page.keyboard.press('Escape');
  await expect(box.getByRole('button', { name: 'Alert: 1 day before deadline' })).toBeVisible();
  await box.getByRole('button', { name: 'Add task' }).click();
  const tax = () => [...server.state().tasks.values()].find((t) => t.title === 'Pay the tax');
  await expect.poll(() => tax()?.alerts).toMatchObject([{ type: 'deadline', minutesBefore: 1440 }]);
  expect(tax()?.deadline).toBe('2026-03-20');
});

test('an input method can compose without saving or losing text', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('p1 ');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'かい', selectionStart: 2, selectionEnd: 2 });
  await expect(titleOf(box)).toHaveValue('p1 かい');
  await titleOf(box).dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  await expect(box).toBeVisible();
  await cdp.send('Input.insertText', { text: '買い物' });
  await expect(titleOf(box)).toHaveValue('p1 買い物');
  await expect(marks(box)).toHaveText(['p1']);
  await page.keyboard.press('Enter');
  await expect.poll(() => saved(server, '買い物')?.priority).toBe(1);
});

test('# and / offer names to pick with the keyboard', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Write summary #');
  const projects = page.getByRole('listbox', { name: 'Projects' });
  await expect(projects.getByRole('option')).toHaveCount(6);
  await page.keyboard.type('w');
  await expect(projects.getByRole('option').first()).toHaveText('Work');
  await page.keyboard.press('ArrowDown');
  await expect(projects.getByRole('option', { selected: true })).toHaveText(/Website relaunch/);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(titleOf(box)).toHaveValue('Write summary #Work ');
  await expect(projects).toHaveCount(0);

  await page.keyboard.type('/re');
  await expect(page.getByRole('listbox', { name: 'Sections' }).getByRole('option')).toHaveText(['/Reports']);
  await page.keyboard.press('Tab');
  await expect(marks(box)).toHaveText(['#Work', '/Reports']);
  await expect(box.getByRole('button', { name: 'Project: Work / Reports' })).toBeVisible();

  // Escape closes only the popup.
  await page.keyboard.type('#');
  await expect(projects).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(projects).toHaveCount(0);
  await expect(box).toBeVisible();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await expect.poll(() => saved(server, 'Write summary')).toMatchObject({ projectId: 'work', sectionId: 'reports' });
});

test('popup: the mouse works too, and Ctrl+Z takes the pick back', async ({ page, open }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Mop #hou');
  await page.getByRole('option', { name: 'Household' }).click();
  await expect(titleOf(box)).toBeFocused();
  await expect(titleOf(box)).toHaveValue('Mop #Household ');
  await page.keyboard.press('Control+z');
  await expect(titleOf(box)).toHaveValue(/^Mop #(hou)?$/);
});

test.describe('projects with the same name', () => {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  for (const id of ['one', 'two']) b.run({ type: 'project.add', id, name: 'Errands' });
  test.use({ seed: b.seed });
  test('the picked one is used', async ({ page, open, server }) => {
    for (const [i, id] of ['one', 'two'].entries()) {
      const box = await quickAdd(page, open);
      await page.keyboard.type(`Task ${i} #err`);
      await page.getByRole('option').nth(i).click();
      await expect(box.getByRole('button', { name: 'Project: Errands' })).toBeVisible();
      await page.keyboard.press('Enter');
      await expect.poll(() => saved(server, `Task ${i}`)?.projectId).toBe(id);
    }
  });
});

test('chips: a picked value replaces the words, later words count again, and x removes it', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Call Ben tomorrow p1');
  await box.getByRole('button', { name: 'Date: Tomorrow' }).click();
  await page.getByRole('dialog', { name: 'Date' }).getByRole('button', { name: 'Next week' }).click();
  await expect(titleOf(box)).toHaveValue('Call Ben p1');
  await expect(titleOf(box)).toBeFocused();
  await expect(box.getByRole('button', { name: 'Date: Monday' })).toBeVisible();
  await page.keyboard.type(' friday');
  await expect(marks(box)).toHaveText(['p1', 'friday']);
  await expect(box.getByRole('button', { name: 'Date: Friday' })).toBeVisible();
  await clickMark(page, marks(box).nth(1));
  await expect(marks(box)).toHaveText(['p1']);

  await box.getByRole('button', { name: 'Priority: P1' }).click();
  await page.keyboard.press('3');
  await expect(box.getByRole('button', { name: 'Priority: P3' })).toBeVisible();
  await expect(titleOf(box)).toHaveValue('Call Ben friday');
  await box.getByRole('button', { name: 'Remove priority' }).click();
  await expect(box.getByRole('button', { name: 'Priority', exact: true })).toBeVisible();

  await box.getByRole('button', { name: 'Project: Uncategorized' }).click();
  await page.keyboard.type('garden');
  await page.keyboard.press('Enter');
  await expect(box.getByRole('button', { name: 'Project: Household / Garden' })).toBeVisible();
  if (REMINDERS) {
    await box.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitemradio', { name: 'Keep as reminder' }).click();
    await expect(box.locator('[data-chip="reminder"]')).toBeVisible();
    await expect(box.locator('[data-chip="date"]')).toHaveCount(0);
  }
  await titleOf(box).press('Enter');
  await expect.poll(() => saved(server, 'Call Ben friday')).toMatchObject({
    priority: 4, projectId: 'home', sectionId: 'garden', reminder: REMINDERS, ...(REMINDERS && { due: null }),
  });
});

test('alerts: 30 minutes before by default, removable, and more in the picker', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Meet Ana today 3pm');
  await expect(box.getByRole('button', { name: 'Alert: 30 min before' })).toBeVisible();
  await box.getByRole('button', { name: 'Remove alert 30 min before' }).click();
  await expect(box.getByRole('button', { name: 'Alert', exact: true })).toBeVisible();

  await box.getByRole('button', { name: 'Alert', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Alerts' });
  await picker.getByRole('button', { name: '10 min before' }).click();
  await picker.getByRole('textbox').fill('tomorrow 9am');
  await page.keyboard.press('Enter');
  await picker.getByRole('textbox').fill('45 min before');
  await page.keyboard.press('Enter');
  await picker.getByRole('button', { name: '10 min before' }).click();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(box.locator('[data-chip="alert"]')).toHaveText(['Tomorrow 9:00 AM', '45 min before']);
  await titleOf(box).press('Enter');
  await expect.poll(() => saved(server, 'Meet Ana')?.alerts).toMatchObject([
    { type: 'absolute', at: '2026-03-12T09:00' }, { type: 'relative', minutesBefore: 45 },
  ]);
});

test('closing with text asks first', async ({ page, open, server }) => {
  const before = server.state().tasks.size;
  const box = await quickAdd(page, open);
  await page.keyboard.type('Half a thought');
  await page.keyboard.press('Escape');
  const question = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(titleOf(box)).toBeFocused();
  await expect(titleOf(box)).toHaveValue('Half a thought');
  await page.mouse.click(5, 5);
  await question.getByRole('button', { name: 'Discard' }).click();
  await expect(box).toHaveCount(0);

  await page.keyboard.press('q');
  await expect(titleOf(box)).toHaveValue('');
  await box.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(server.state().tasks.size).toBe(before);
});

test('date picker: typing, month grid by keyboard, time, repeat, no date', async ({ page, open }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Trip');
  const picker = page.getByRole('dialog', { name: 'Date', exact: true });
  const date = box.locator('[data-chip="date"] button').first();

  await date.click();
  await page.keyboard.type('fri 3pm');
  await expect(picker.getByRole('button', { name: 'Friday, March 13 2026' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  await expect(date).toHaveText('Friday 3:00 PM');

  await date.click();
  await expect(picker.getByRole('textbox')).toHaveValue('Friday 3:00 PM');
  await picker.getByRole('button', { name: 'Friday, March 13 2026' }).focus();
  await page.keyboard.press('PageDown');
  await expect(picker.getByRole('heading', { name: 'April 2026' })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Monday, April 13 2026' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(picker.getByRole('button', { name: 'Tuesday, April 14 2026' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(date).toHaveText('Apr 14 3:00 PM');

  await date.click();
  await picker.getByRole('button', { name: '3:00 PM' }).click();
  await page.getByRole('dialog', { name: 'Time' }).getByRole('combobox').fill('8:15');
  await page.keyboard.press('Enter');
  await expect(date).toHaveText(/Apr 14 8:15/);

  await date.click();
  await picker.getByRole('button', { name: 'Repeat' }).click();
  await page.getByRole('menuitemradio', { name: 'Every week on Tuesday' }).click();
  await expect(date).toHaveText(/Apr 14 8:15/);
  await date.click();
  await expect(picker.getByRole('textbox')).toHaveValue(/^every tuesday at/);
  await picker.getByRole('button', { name: 'Postpone' }).click();
  await expect(date).toHaveText(/Apr 21 8:15/);

  await date.click();
  await picker.getByRole('button', { name: 'No date' }).click();
  await expect(date).toHaveText('Date');
  await expect(box.locator('[data-chip="alert"]')).toHaveText('Alert');
});

test('deadline picker takes days and times but no repeats, and marks busy days', async ({ page, open, server }) => {
  const box = await quickAdd(page, open);
  await page.keyboard.type('Tax form');
  await box.getByRole('switch', { name: 'Deadline' }).click();
  await box.getByRole('button', { name: 'Date', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Deadline' });
  await expect(picker.getByRole('button', { name: /March 17 2026, has tasks/ })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Repeat' })).toHaveCount(0);
  await page.keyboard.type('every fri');
  await expect(picker.getByText('A deadline cannot repeat')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(picker).toBeVisible();
  await picker.getByRole('textbox').fill('mar 30');
  await page.keyboard.press('Enter');
  const chip = box.getByRole('button', { name: /^Deadline: / });
  await expect(chip).toHaveAccessibleName('Deadline: Mar 30');
  // A time from the list keeps the day, and another day keeps the time.
  await chip.click();
  await picker.getByRole('button', { name: 'Time' }).click();
  await page.keyboard.type('3pm');
  await page.keyboard.press('Enter');
  await expect(chip).toHaveAccessibleName('Deadline: Mar 30 3:00 PM');
  await chip.click();
  await picker.getByRole('button', { name: /^Tomorrow/ }).click();
  await expect(chip).toHaveAccessibleName('Deadline: Tomorrow 3:00 PM');
  await titleOf(box).press('Enter');
  await expect.poll(() => saved(server, 'Tax form')?.deadline).toBe('2026-03-12T15:00');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, seed: emptySeed() });
  test('fits the screen as a sheet', async ({ page, open }) => {
    const box = await quickAdd(page, open);
    await page.keyboard.type('Call tomorrow 5pm p1 !1 hour before');
    const size = await box.evaluate((e) => ({ over: e.scrollWidth - e.clientWidth, bottom: e.getBoundingClientRect().bottom }));
    expect(size.over).toBeLessThanOrEqual(0);
    expect(Math.round(size.bottom)).toBe(780);
    await box.locator('[data-chip="date"] button').first().tap();
    const sheet = page.getByRole('dialog', { name: 'Date', exact: true });
    expect(Math.round((await sheet.boundingBox())!.width)).toBe(390);
  });
});

test.describe('inline', () => {
  test.use({ seed: emptySeed() });
  test('stays open after adding, keeps the order, and edits in place', async ({ page, open, server }) => {
    await open('#/inbox');
    await page.getByRole('main').getByRole('button', { name: 'Add task' }).first().click();
    const form = page.getByRole('form', { name: 'Add task' });
    await expect(titleOf(form)).toBeFocused();
    for (const title of ['First', 'Second']) {
      await page.keyboard.type(`${title} today`);
      await page.keyboard.press('Enter');
      await expect(titleOf(form)).toHaveValue('');
      await expect(titleOf(form)).toBeFocused();
    }
    await expect.poll(() => server.state().tasks.size).toBe(2);
    expect(saved(server, 'First')!.order < saved(server, 'Second')!.order).toBe(true);
    await page.keyboard.type('Third');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard' }).click();
    await expect(form).toHaveCount(0);
  });

  test('a click elsewhere closes it only while it is empty', async ({ page, open, server }) => {
    await open('#/inbox');
    const main = page.getByRole('main');
    const form = page.getByRole('form', { name: 'Add task' });
    const heading = main.getByRole('heading', { level: 1 });
    await main.getByRole('button', { name: 'Add task' }).first().click();
    await page.keyboard.type('First');
    await page.keyboard.press('Enter');
    await expect(titleOf(form)).toHaveValue('');
    // A picker belongs to the editor, and so does the click that closes it.
    await form.getByRole('button', { name: 'Priority' }).click();
    await expect(page.locator('[data-backdrop]')).toHaveCount(1);
    await page.mouse.click(5, 740);
    await expect(page.locator('[data-backdrop]')).toHaveCount(0);
    await expect(form).toBeVisible();
    await titleOf(form).fill('Half');
    await heading.click();
    await expect(titleOf(form)).toHaveValue('Half');
    await titleOf(form).fill('');
    await heading.click();
    await expect(form).toHaveCount(0);
    // The click also does what it is for.
    await main.getByRole('button', { name: 'Add task' }).first().click();
    await expect(titleOf(form)).toBeFocused();
    await main.getByText('First', { exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(form).toHaveCount(0);
    expect(server.state().tasks.size).toBe(1);
  });
});

test('editing a task keeps its title as it is and saves only what changed', async ({ page, open, server }) => {
  server.run({ type: 'task.update', id: 'oven', fields: { title: 'Clean the monday oven' } });
  await open('#/project/home');
  await page.getByText('Clean the monday oven').hover();
  await page.locator('[data-task-id="oven"]').getByRole('button', { name: 'Edit' }).first().click();
  const form = page.getByRole('form', { name: 'Edit task' });
  await expect(titleOf(form)).toHaveValue('Clean the monday oven');
  await expect(marks(form)).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Date: Mar 3' })).toBeVisible();
  // Meanwhile the description changes on another device.
  server.run({ type: 'task.update', id: 'oven', fields: { description: 'From elsewhere' } });
  await page.keyboard.type(' p1 tomorrow 4pm');
  await expect(marks(form)).toHaveText(['p1', 'tomorrow 4pm']);
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect.poll(() => server.state().tasks.get('oven')).toMatchObject({
    title: 'Clean the monday oven', description: 'From elsewhere', priority: 1, sectionId: 'kitchen',
    due: { date: '2026-03-12T16:00' }, alerts: [{ minutesBefore: 30 }],
  });
});
