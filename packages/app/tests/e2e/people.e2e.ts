/** A section used for people: cards, a person's page, the timeline and next steps. */
import type { Locator, Page } from '@playwright/test';
import { expect, SeedBuilder, test } from './helpers.ts';
import type { Seed } from './seed.ts';
import { smallTargets } from './touch-size.ts';

function seed(): Seed {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  b.run({ type: 'project.add', id: 'career', name: 'Career', color: 'blue', icon: 'briefcase', view: { layout: 'board' } });
  b.run({ type: 'section.add', id: 'jobs', projectId: 'career', name: 'Job Hunt' });
  b.run({ type: 'section.add', id: 'net', projectId: 'career', name: 'Network' });
  b.run({ type: 'task.add', id: 'apply', title: 'Apply somewhere', sectionId: 'jobs' });
  b.run({ type: 'task.add', id: 'ann', title: 'Ann Lee', sectionId: 'net', priority: 1, description: 'Works at Initech' }, 200);
  b.run({ type: 'task.add', id: 'bo', title: 'Bo', sectionId: 'net', priority: 2 }, 200);
  return b.seed;
}
test.use({ seed: seed() });

const card = (page: Page, id: string): Locator => page.getByRole('main').locator(`[data-task-id="${id}"]`);
const person = (page: Page, name: string): Locator => page.getByRole('dialog', { name, exact: true });
const toast = (page: Page): Locator => page.getByRole('status', { name: 'Notifications' });
const entries = (page: Page): Locator => page.getByRole('region', { name: 'Timeline' }).getByRole('article');

async function usePeople(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Menu for Network' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Use for people' }).or(page.getByRole('menuitemradio', { name: 'Use for people' })).click();
  await expect(card(page, 'ann')).toContainText('No contact logged yet');
}

test('a section is switched to people and back', async ({ page, open, server }) => {
  await open('#/project/career');
  await expect(page.getByRole('checkbox', { name: 'Complete Ann Lee' })).toBeVisible();
  await usePeople(page);
  await expect(page.getByRole('checkbox', { name: 'Complete Ann Lee' })).toHaveCount(0);
  await expect(card(page, 'ann').locator('[data-avatar]')).toHaveText('AL');
  await expect(page.getByRole('region', { name: 'Network' }).getByRole('button', { name: 'Add person' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Job Hunt' }).getByRole('button', { name: 'Add task' })).toBeVisible();
  // People are no tasks to do.
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Career/ })).toContainText('1');
  await expect.poll(() => server.state().sections.get('net')?.people).toBe(true);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('checkbox', { name: 'Complete Ann Lee' })).toBeVisible();
});

test('logging a contact with a next step shows on the page, the card, in Upcoming and on Home', async ({ page, open, server }) => {
  await open('#/project/career');
  await usePeople(page);
  await card(page, 'ann').click();
  const dialog = person(page, 'Ann Lee');
  await expect(dialog.getByText('Nothing yet.')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: /Ann Lee/ })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /^(Date|Deadline|Alerts)/ })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Log contact' }).click();
  const form = dialog.getByRole('form', { name: 'Log contact' });
  await expect(form.getByLabel('What happened')).toBeFocused();
  await expect(form.getByLabel('Date of contact')).toHaveValue('2026-03-11');
  await form.getByLabel('Date of contact').fill('2026-03-09');
  await form.getByLabel('What happened').fill('Coffee in Lisbon\nTalked about tea');
  await form.getByLabel('Next time').fill('Send slides today');
  await form.getByRole('button', { name: 'Log contact' }).click();
  await expect(form).toHaveCount(0);
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page)).toContainText('Mar 9 · 2 days ago');
  await expect(entries(page)).toContainText('Talked about tea');
  await expect(dialog).toContainText('Send slides');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card(page, 'ann')).toContainText('Met Mar 9 · 2 days ago');

  await expect.poll(() => [...server.state().contacts.values()].map((c) => [c.personId, c.kind, c.date])).toEqual([['ann', 'met', '2026-03-09']]);
  const step = [...server.state().tasks.values()].find((t) => t.title === 'Send slides')!;
  expect(step).toMatchObject({ parentId: 'ann', sectionId: 'net', due: { date: '2026-03-11' } });

  await page.keyboard.press('g');
  await page.keyboard.press('h');
  await expect(card(page, step.id)).toContainText('Ann Lee');
  await page.keyboard.press('g');
  await page.keyboard.press('u');
  await expect(card(page, step.id)).toContainText('Ann Lee: Send slides');

  await page.reload();
  await expect(card(page, step.id)).toContainText('Ann Lee: Send slides');
});

test('entries are changed, deleted and brought back', async ({ page, open, server }) => {
  server.run({ type: 'section.update', id: 'net', fields: { people: true } });
  server.run({ type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-01-05', kind: 'message', note: 'Sent the letter' });
  server.run({ type: 'contact.add', id: 'c2', personId: 'ann', date: '2025-06-29', kind: 'met', note: 'In Lisbon' });
  await open('#/project/career');
  await card(page, 'ann').click();
  const dialog = person(page, 'Ann Lee');
  await expect(entries(page)).toHaveText([/Message.*Sent the letter/s, /Met.*Jun 29, 2025.*In Lisbon/s]);
  await expect(dialog).toContainText('Last metJun 29, 2025');

  await entries(page).first().hover();
  await entries(page).first().getByRole('button', { name: 'Edit contact' }).click();
  const form = dialog.getByRole('form', { name: 'Edit contact' });
  await expect(form.getByLabel('Next time')).toHaveCount(0);
  await form.getByText('Call', { exact: true }).click();
  await form.getByLabel('What happened').fill('Called instead');
  await page.keyboard.press('Control+Enter');
  await expect(entries(page).first()).toContainText(/Call.*Called instead/s);

  await entries(page).first().hover();
  await entries(page).first().getByRole('button', { name: 'Delete contact' }).click();
  await expect(entries(page)).toHaveCount(1);
  await toast(page).getByRole('button', { name: 'Undo' }).last().click();
  await expect(entries(page)).toHaveCount(2);
  await expect.poll(() => server.state().contacts.get('c1')).toMatchObject({ kind: 'call', note: 'Called instead', deleted: false });
});

test('what is being typed is not lost without a question', async ({ page, open }) => {
  await open('#/project/career');
  await usePeople(page);
  await card(page, 'ann').click();
  const dialog = person(page, 'Ann Lee');
  await dialog.getByRole('button', { name: 'Log contact' }).click();
  await dialog.getByLabel('What happened').fill('Long story');
  await dialog.getByRole('button', { name: 'Close' }).click();
  const question = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog.getByLabel('What happened')).toHaveValue('Long story');
  await dialog.getByLabel('What happened').press('Escape');
  await question.getByRole('button', { name: 'Discard' }).click();
  await expect(dialog.getByRole('form')).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test('a future day cannot be logged', async ({ page, open }) => {
  await open('#/project/career');
  await usePeople(page);
  await card(page, 'ann').click();
  const form = page.getByRole('form', { name: 'Log contact' });
  await person(page, 'Ann Lee').getByRole('button', { name: 'Log contact' }).click();
  await form.getByLabel('Date of contact').fill('2026-03-12');
  await expect(form.getByRole('button', { name: 'Log contact' })).toBeDisabled();
});

test('keep in touch marks people when it is time', async ({ page, open, server }) => {
  server.run({ type: 'section.update', id: 'net', fields: { people: true } });
  server.run({ type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-01-05', kind: 'message' });
  await open('#/project/career');
  await card(page, 'ann').click();
  const dialog = person(page, 'Ann Lee');
  await dialog.getByRole('button', { name: 'Keep in touch: none' }).click();
  await page.getByRole('menuitemradio', { name: 'Every 3 months' }).click();
  await expect(dialog).toContainText('Reach out by Apr 5');
  await dialog.getByRole('button', { name: 'Keep in touch: Every 3 months' }).click();
  await page.getByRole('menuitemradio', { name: 'Every month' }).click();
  await page.keyboard.press('Escape');
  await expect(card(page, 'ann')).toContainText('Time to reach out');
  await expect(card(page, 'bo')).not.toContainText('Time to reach out');
  await expect.poll(() => server.state().tasks.get('ann')?.keepInTouch).toBe(1);
  await page.keyboard.press('g');
  await page.keyboard.press('h');
  await expect(page.getByRole('main')).toContainText('Nothing due today');
  await expect(card(page, 'ann')).toHaveCount(0);
});

test('Home has a line with who it is time to be in touch with, which can be turned off', async ({ page, open, server }) => {
  server.run({ type: 'batch', commands: [
    { type: 'section.update', id: 'net', fields: { people: true } },
    { type: 'task.update', id: 'ann', fields: { keepInTouch: 1 } }, { type: 'task.update', id: 'bo', fields: { keepInTouch: 6 } },
    { type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-02-01', kind: 'met' }, { type: 'contact.add', id: 'c2', personId: 'bo', date: '2026-02-01', kind: 'met' },
  ] });
  await open('#/home');
  const line = page.getByRole('region', { name: 'Time to reach out' });
  await expect(line.getByRole('button', { name: /Ann Lee/ })).toContainText('5 weeks ago');
  await expect(line.getByRole('button', { name: /Bo/ })).toHaveCount(0);
  if (process.env.TODOER_SHOTS) await page.screenshot({ path: `${process.env.TODOER_SHOTS}/home-people.png` });
  await line.getByRole('button', { name: /Ann Lee/ }).click();
  await expect(person(page, 'Ann Lee')).toBeVisible();
  await page.keyboard.press('Escape');
  await line.getByRole('button', { name: 'Hide people on Home' }).click();
  await expect(line).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Upcoming' })).toBeVisible();
  await expect(line).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('checkbox', { name: 'Show people it is time to be in touch with' }).check();
  await page.keyboard.press('Escape');
  await expect(line).toBeVisible();
});

test('the menu logs a contact, and people cannot be completed', async ({ page, open, server }) => {
  await open('#/project/career');
  await usePeople(page);
  await card(page, 'bo').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Menu for Bo' });
  await expect(menu.getByText('Keep as reminder')).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Log contact' }).click();
  const dialog = page.getByRole('dialog', { name: 'Log contact with Bo' });
  await dialog.getByText('Message', { exact: true }).click();
  await dialog.getByLabel('What happened').fill('Asked for a roadmap');
  await dialog.getByRole('button', { name: 'Log contact' }).click();
  await expect(card(page, 'bo')).toContainText('Messaged Mar 11 · today');

  await card(page, 'bo').hover();
  await page.keyboard.press('e');
  await expect(toast(page)).toContainText('People are not completed');
  await expect(card(page, 'bo')).toBeVisible();
  expect(server.state().tasks.get('bo')!.completedAt).toBeNull();

  await page.keyboard.press('Control+k');
  await page.getByRole('searchbox').fill('roadmap');
  await expect(page.getByRole('option', { name: /Bo/ })).toContainText('Asked for a roadmap');
});

test('adding a person takes names like April as they are', async ({ page, open, server }) => {
  await open('#/project/career');
  await usePeople(page);
  await page.getByRole('region', { name: 'Network' }).getByRole('button', { name: 'Add person' }).click();
  const form = page.getByRole('form', { name: 'Add person' });
  await expect(form.getByRole('button', { name: 'Date' })).toHaveCount(0);
  await form.getByLabel('Name', { exact: true }).fill('April Friday p1');
  await form.getByLabel('About').fill('From the meetup');
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => [...server.state().tasks.values()].find((t) => t.title === 'April Friday'))
    .toMatchObject({ due: null, priority: 1, sectionId: 'net', description: 'From the meetup' });
});

test('someone moved out of the section keeps the timeline', async ({ page, open, server }) => {
  server.run({ type: 'section.update', id: 'net', fields: { people: true } });
  server.run({ type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-01-05', kind: 'message', note: 'Sent the letter' });
  server.run({ type: 'task.move', id: 'ann', sectionId: 'jobs' });
  await open('#/project/career');
  await card(page, 'ann').click();
  await expect(entries(page)).toContainText('Sent the letter');
  await expect(person(page, 'Ann Lee').getByRole('checkbox', { name: 'Complete Ann Lee' })).toBeVisible();
});

for (const [name, layout] of [['board', 'board'], ['list', 'list']] as const) {
  test(`looks right as a ${name}`, async ({ page, open, server }) => {
    if (layout !== 'board') server.run({ type: 'project.update', id: 'career', fields: { view: { layout } } });
    server.run({ type: 'section.update', id: 'net', fields: { people: true } });
    server.run({ type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-01-05', kind: 'message', note: 'Sent the letter' });
    server.run({ type: 'contact.add', id: 'c2', personId: 'ann', date: '2025-06-29', kind: 'met', note: 'Coffee in Lisbon.\nTalked about her new team' });
    server.run({ type: 'task.update', id: 'ann', fields: { keepInTouch: 1 } });
    server.run({ type: 'task.add', id: 'next', title: 'Ask about the internship', parentId: 'ann' });
    await open('#/project/career');
    await expect(card(page, 'next')).toBeVisible();
    if (process.env.PEOPLE_SHOTS) await page.screenshot({ path: `${process.env.PEOPLE_SHOTS}/${name}.png` });
    await card(page, 'ann').click();
    await person(page, 'Ann Lee').getByRole('button', { name: 'Log contact' }).click();
    if (process.env.PEOPLE_SHOTS) await page.screenshot({ path: `${process.env.PEOPLE_SHOTS}/${name}-person.png` });
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a contact is logged, with targets large enough for a finger', async ({ page, open, server }) => {
    server.run({ type: 'section.update', id: 'net', fields: { people: true } });
    server.run({ type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-01-05', kind: 'message', note: 'Sent the letter' });
    await open('#/project/career');
    await card(page, 'ann').tap();
    const dialog = person(page, 'Ann Lee');
    await expect(entries(page)).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Log contact' }).tap();
    const form = dialog.getByRole('form', { name: 'Log contact' });
    await form.getByLabel('What happened').fill('Met at the fair');
    if (process.env.PEOPLE_SHOTS) await page.screenshot({ path: `${process.env.PEOPLE_SHOTS}/phone.png` });
    expect(await smallTargets(page)).toEqual([]);
    await form.getByRole('button', { name: 'Log contact' }).tap();
    await expect(entries(page)).toHaveCount(2);
    const width = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    expect(width[0]).toBeLessThanOrEqual(width[1]!);
  });
});

test('the card has a button to log, and search names the person of a next step', async ({ page, open, server }) => {
  server.run({ type: 'section.update', id: 'net', fields: { people: true } });
  server.run({ type: 'task.add', id: 'next', title: 'Send slides', parentId: 'ann' });
  await open('#/project/career');
  await card(page, 'bo').hover();
  await card(page, 'bo').getByRole('button', { name: 'Log contact' }).click();
  const dialog = page.getByRole('dialog', { name: 'Log contact with Bo' });
  await dialog.getByRole('button', { name: 'Log contact' }).click();
  await expect(card(page, 'bo')).toContainText('Met Mar 11');
  await page.keyboard.press('Control+k');
  await page.getByRole('searchbox').fill('slides');
  await expect(page.getByRole('option', { name: /Send slides/ })).toContainText('Ann Lee');
});

const log = (page: Page, id: string): Locator => page.getByRole('main').locator(`[data-log="${id}"]`);

for (const layout of ['board', 'list'] as const) {
  test(`the toggle folds next steps and past contacts together in a ${layout}`, async ({ page, open, server }) => {
    if (layout === 'list') server.run({ type: 'project.update', id: 'career', fields: { view: { layout } } });
    server.run({ type: 'section.update', id: 'net', fields: { people: true } });
    server.run({ type: 'task.add', id: 'next', title: 'Send slides', parentId: 'ann' });
    server.run({ type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-01-05', kind: 'message', note: 'Sent the letter' });
    server.run({ type: 'contact.add', id: 'c2', personId: 'ann', date: '2025-06-29', kind: 'met', note: 'In Lisbon' });
    server.run({ type: 'contact.add', id: 'c3', personId: 'bo', date: '2026-03-01', kind: 'call' });
    await open('#/project/career');
    await expect(log(page, 'ann').getByRole('listitem')).toHaveText([/Message.*Jan 5.*Sent the letter/s, /Met.*Jun 29, 2025.*In Lisbon/s]);
    // Next steps first, then the past, all before the next person.
    const tops = await Promise.all([card(page, 'ann'), card(page, 'next'), log(page, 'ann'), card(page, 'bo'), log(page, 'bo')].map(async (l) => (await l.boundingBox())!.y));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));

    const toggle = card(page, 'ann').getByRole('button', { name: 'Timeline: 0 of 1 next steps done, 2 contacts' });
    await toggle.click();
    await expect(log(page, 'ann')).toHaveCount(0);
    await expect(card(page, 'next')).toHaveCount(0);
    await expect(log(page, 'bo')).toBeVisible();
    await expect.poll(() => server.state().tasks.get('ann')?.collapsed).toBe(true);
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(log(page, 'ann')).toHaveCount(0);
    await toggle.click();
    await expect(log(page, 'ann')).toBeVisible();
    await expect(card(page, 'next')).toBeVisible();

    // Someone without next steps has the toggle too.
    await card(page, 'bo').getByRole('button', { name: /^Timeline: .* 1 contact$/ }).click();
    await expect(log(page, 'bo')).toHaveCount(0);

    await log(page, 'ann').getByText('In Lisbon').click();
    await expect(person(page, 'Ann Lee')).toBeVisible();
  });
}

test('a long timeline is cut on the card', async ({ page, open, server }) => {
  server.run({ type: 'section.update', id: 'net', fields: { people: true } });
  for (let i = 1; i <= 7; i++) server.run({ type: 'contact.add', id: `c${i}`, personId: 'ann', date: `2026-02-0${i}`, kind: 'met', note: `Talk ${i}` });
  await open('#/project/career');
  await expect(log(page, 'ann').getByRole('listitem')).toHaveCount(6);
  await expect(log(page, 'ann')).toContainText('Talk 7');
  await expect(log(page, 'ann')).toContainText('2 earlier');
});

test('a person is dragged with the timeline, by it, and past the one of another', async ({ page, open, server }) => {
  server.run({ type: 'section.update', id: 'net', fields: { people: true } });
  server.run({ type: 'task.add', id: 'next', title: 'Send slides', parentId: 'bo' });
  for (const id of ['ann', 'bo']) server.run({ type: 'contact.add', id: `c-${id}`, personId: id, date: '2026-01-05', kind: 'met', note: `With ${id}` });
  await open('#/project/career');
  const from = (await log(page, 'ann').boundingBox())!;
  const to = (await log(page, 'bo').boundingBox())!;
  await page.mouse.move(from.x + 120, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 40, { steps: 4 });
  await page.mouse.move(to.x + 120, to.y + to.height - 4, { steps: 8 });
  await expect(log(page, 'ann')).toHaveAttribute('data-moving', '');
  await page.mouse.up();
  await expect(log(page, 'ann')).not.toHaveAttribute('data-moving');
  await expect.poll(async () => (await card(page, 'ann').boundingBox())!.y > (await log(page, 'bo').boundingBox())!.y).toBe(true);
  expect(server.state().tasks.get('ann')).toMatchObject({ parentId: null, sectionId: 'net' });
});
