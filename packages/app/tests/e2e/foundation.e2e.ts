import { emptySeed, expect, freezeTime, openApp, sampleSeed, test, TestServer } from './helpers.ts';


test('smoke: sidebar, screens and the data from the server', async ({ page, open }) => {
  await open();
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: /^Website relaunch/ }).first()).toBeVisible();
  await expect(nav.getByText('Garden shed 2025')).toHaveCount(0);

  await nav.getByRole('link', { name: /^Household/ }).click();
  await expect(page).toHaveURL(/#\/project\/home$/);
  await expect(page).toHaveTitle('Household - Todoer');
  await expect(page.getByText('Sharpen the knives')).toBeVisible();
  await nav.getByRole('region', { name: 'Projects' }).getByRole('link').first().click();
  await expect(page).toHaveURL(/#\/inbox$/);
  await expect(page.getByRole('heading', { name: 'Uncategorized', level: 1 })).toBeVisible();
  await expect(nav.getByRole('link', { name: /^Uncategorized/ })).toHaveAttribute('aria-current', 'page');
  for (const name of ['Calendar', 'Home']) {
    await nav.getByRole('link', { name: new RegExp(`^${name}`) }).first().click();
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  }
});

test('completing a task syncs, shows a toast, and can be undone', async ({ page, open, server }) => {
  await open('#/project/home');
  await page.getByRole('checkbox', { name: 'Complete Sharpen the knives' }).click();
  await expect(page.getByText('Sharpen the knives')).toHaveCount(0);
  await expect.poll(() => server.state().tasks.get('knives')?.completedAt).toBeTruthy();
  await page.getByRole('status', { name: 'Notifications' }).getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('Sharpen the knives')).toBeVisible();
  await expect.poll(() => server.state().tasks.get('knives')?.completedAt).toBeNull();

  await page.getByRole('checkbox', { name: 'Complete Sharpen the knives' }).click();
  await expect(page.getByText('Sharpen the knives')).toHaveCount(0);
  await page.keyboard.press('z');
  await expect(page.getByText('Sharpen the knives')).toBeVisible();
  await expect(page.getByText('Undone: 1 task completed')).toBeVisible();
});

test('a change on another device appears at once', async ({ page, open, server }) => {
  await open('#/project/home');
  await expect(page.getByText('Sharpen the knives')).toBeVisible();
  server.run({ type: 'task.update', id: 'knives', fields: { title: 'Sharpen all knives' } });
  await expect(page.getByText('Sharpen all knives')).toBeVisible();
});

test('works offline, survives a reload of the data, and catches up', async ({ page, open, server, context }) => {
  await open('#/project/home');
  await expect(page.getByText('Sharpen the knives')).toBeVisible();
  await context.route('**/api/**', (route) => route.abort());
  await page.getByRole('checkbox', { name: 'Complete Sharpen the knives' }).click();
  await expect(page.getByRole('button', { name: /^Offline\..*waiting/ })).toBeVisible();
  expect(server.state().tasks.get('knives')?.completedAt).toBeNull();

  await page.reload();
  await expect(page.getByText('Clean the oven')).toBeVisible();
  await expect(page.getByText('Sharpen the knives')).toHaveCount(0);

  await context.unroute('**/api/**');
  // The app also tries again by itself, and the button may be gone by then.
  await page.getByRole('button', { name: /^Offline\./ }).click({ timeout: 3000 }).catch(() => {});
  await expect.poll(() => server.state().tasks.get('knives')?.completedAt).toBeTruthy();
  await expect(page.getByRole('button', { name: /^Offline\./ })).toHaveCount(0);
});

test('two tabs stay in step without the server', async ({ page, open, server, context }) => {
  await open('#/project/home');
  const other = await context.newPage();
  await openApp(other, server, '#/project/home');
  await expect(other.getByText('Sharpen the knives')).toBeVisible();
  await context.route('**/api/**', (route) => route.abort());
  await page.getByRole('checkbox', { name: 'Complete Sharpen the knives' }).click();
  await expect(other.getByText('Sharpen the knives')).toHaveCount(0);
  await other.getByRole('checkbox', { name: 'Complete Clean the oven' }).click();
  await expect(page.getByText('Clean the oven')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Trim the hedge')).toBeVisible();
  await expect(page.getByText(/Clean the oven|Sharpen the knives/)).toHaveCount(0);
});

test.describe('brand new server', () => {
  test.use({ seed: null });
  test('gets one Inbox, also with two devices', async ({ page, open, server, browser }) => {
    await open('#/inbox');
    await expect(page.getByRole('heading', { name: 'Uncategorized', level: 1 })).toBeVisible();
    const context = await browser.newContext();
    const second = await context.newPage();
    await openApp(second, server, '#/inbox');
    await expect(second.getByRole('heading', { name: 'Uncategorized', level: 1 })).toBeVisible();
    await expect.poll(() => [...server.state().projects.keys()]).toEqual(['inbox']);
    await context.close();
  });
});

test.describe('empty', () => {
  test.use({ seed: emptySeed() });
  test('Q adds a task, typed letters stay text', async ({ page, open, server }) => {
    await open('#/inbox');
    await page.keyboard.press('q');
    const dialog = page.getByRole('dialog', { name: 'Add task' });
    await expect(dialog.getByRole('textbox', { name: 'Task name' })).toBeFocused();
    await page.keyboard.type('Quiz my mom tomorrow p1');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Quiz my mom')).toBeVisible();
    await expect.poll(() => [...server.state().tasks.values()][0])
      .toMatchObject({ title: 'Quiz my mom', priority: 1, projectId: 'inbox', due: { date: '2026-03-12' } });
  });

  test('Uncategorized is in the sidebar only while it has open tasks', async ({ page, open }) => {
    await open('#/inbox');
    const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Uncategorized/ });
    await expect(page.getByText('Nothing uncategorized')).toBeVisible();
    await expect(link).toHaveCount(0);
    await page.keyboard.press('q');
    await page.keyboard.type('Buy milk');
    await page.keyboard.press('Enter');
    await expect(link).toBeVisible();
    await page.getByRole('checkbox', { name: 'Complete Buy milk' }).click();
    await expect(link).toHaveCount(0);
    await page.keyboard.press('z');
    await expect(link).toBeVisible();
  });
});

test('shortcuts: pairs, sidebar, layers and Escape', async ({ page, open }) => {
  await open();
  await page.keyboard.press('g');
  await page.keyboard.press('u');
  await expect(page).toHaveURL(/#\/upcoming$/);
  const nav = page.getByRole('navigation', { name: 'Main' });
  await page.keyboard.press('m');
  await expect(nav).toHaveCount(0);
  await page.keyboard.press('m');
  await expect(nav).toBeVisible();

  await page.keyboard.press('?');
  const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(list).toBeVisible();
  await page.keyboard.press('m');
  await expect(nav).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);

  await page.keyboard.press('Control+k');
  await expect(page.getByRole('searchbox')).toBeFocused();
});

test('a task has an address: dialog, back, reload and direct link', async ({ page, open }) => {
  await open('#/project/home');
  await page.getByText('Clean the oven').click();
  const dialog = page.getByRole('dialog', { name: 'Clean the oven' });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/#\/task\/oven$/);
  await page.reload();
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/#\/project\/home$/);
  await page.goForward();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toHaveCount(0);

  await page.goto('about:blank');
  await open('#/task/survey');
  await expect(page.getByRole('dialog', { name: 'Summarize customer survey' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/#\/project\/work$/);
});

test('project menu: right-click, keyboard, focus return, and stays on screen', async ({ page, open, server }) => {
  await open();
  const nav = page.getByRole('navigation', { name: 'Main' });
  const link = nav.getByRole('link', { name: /^Household/ });
  await link.focus();
  await link.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(746);
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(link).toBeFocused();

  await link.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  const ask = page.getByRole('dialog', { name: 'Delete project?' });
  await expect(ask.getByRole('button', { name: 'Delete' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(link).toHaveCount(0);
  await expect.poll(() => server.state().projects.get('home')?.deleted).toBe(true);
  await page.keyboard.press('z');
  await expect(link).toBeVisible();
});

test('projects are reordered and nested by dragging', async ({ page, open, server }) => {
  await open();
  const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('region', { name: 'Projects' });
  const row = (name: string) => nav.getByRole('listitem').filter({ hasText: name });
  const drag = async (from: string, to: string, part: number): Promise<void> => {
    const a = (await row(from).boundingBox())!;
    const b = (await row(to).boundingBox())!;
    await page.mouse.move(a.x + 60, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 60, a.y + a.height / 2 - 10, { steps: 3 });
    await page.mouse.move(b.x + 60, b.y + b.height * part, { steps: 8 });
    await page.mouse.up();
  };
  await drag('Trip to Lisbon', 'Household', 0.1);
  await expect(nav.getByRole('listitem')).toHaveText([/Work/, /Website/, /Lisbon/, /Household/, /Spanish/]);
  await expect(page).toHaveURL(/#\/home$/);
  await drag('Spanish course', 'Lisbon', 0.5);
  await expect.poll(() => server.state().projects.get('study')?.parentId).toBe('trip');
});

test('themes', async ({ page, open }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await open();
  const background = (): Promise<string> => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await background()).toBe('rgb(31, 31, 31)');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'system' }).click();
  await expect.poll(background).toBe('rgb(255, 255, 255)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(background).toBe('rgb(31, 31, 31)');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  test('bottom bar, drawer and sheets', async ({ page, open }) => {
    await open();
    await page.getByRole('button', { name: 'Browse' }).click();
    const drawer = page.getByRole('dialog', { name: 'Browse' });
    await drawer.getByRole('link', { name: /^Household/ }).click();
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Household', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'Add task' }).click();
    const sheet = page.getByRole('dialog', { name: 'Add task' });
    await expect(sheet).toBeVisible();
    const box = (await sheet.boundingBox())!;
    expect([Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)]).toEqual([0, 390, 800]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});

test('a server with a token asks for it before showing anything', async ({ browser }) => {
  const server = await TestServer.start(sampleSeed(), 'a-long-test-token');
  const context = await browser.newContext();
  const page = await context.newPage();
  await freezeTime(page);
  await page.goto(server.url);
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('That is not the right password.');
  await page.getByLabel('Password').fill('a-long-test-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: /^Household/ })).toBeVisible();
  await context.close();
  await server.close();
});

test('a change the server refuses is told about and never dropped', async ({ page, open, server }) => {
  await open('#/project/home');
  // As when the server is older than the app, or its limits are lower.
  await page.route('**/api/sync', async (route) => {
    const { patches } = route.request().postDataJSON() as { patches: { fields: { title?: string } }[] };
    const index = patches.findIndex((p) => p.fields.title?.includes('refused'));
    if (index < 0) return route.continue();
    return route.fulfill({ status: 400, json: { error: 'invalid_patch', message: 'no', index } });
  });
  await page.keyboard.press('q');
  await page.keyboard.type('This is refused #Household');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.getByRole('status', { name: 'Notifications' }).getByRole('button', { name: 'Show' }).click();
  const dialog = page.getByRole('dialog', { name: 'Changes not accepted' });
  await expect(dialog.getByRole('listitem')).toHaveText([/This is refused.*Task, all of it/]);
  await page.keyboard.press('Escape');

  // Still there after a reload, and corrected from there.
  await page.reload();
  await page.getByRole('button', { name: /1 change was not accepted by the server and only exists here/ }).click();
  await dialog.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('dialog').getByLabel('Task name').fill('This is fine');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /not accepted/ })).toHaveCount(0);
  await expect.poll(() => [...server.state().tasks.values()].some((t) => t.title === 'This is fine')).toBe(true);
});
