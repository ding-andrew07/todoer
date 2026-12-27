import { expect, SeedBuilder, test } from './helpers.ts';

function bigSeed(): SeedBuilder['seed'] {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  b.run({ type: 'project.add', id: 'big', name: 'Big' });
  for (let s = 0; s < 4; s++) b.run({ type: 'section.add', id: `s${s}`, projectId: 'big', name: `Part ${s}` });
  const due = b.day(0);
  b.run({
    type: 'batch',
    commands: Array.from({ length: 2000 }, (_, i) => ({
      type: 'task.add' as const, id: `t${i}`, title: `Task number ${i}`, priority: ((i % 4) + 1) as 1 | 2 | 3 | 4,
      ...(i % 5 === 4 ? { parentId: `t${i - 1}` } : { sectionId: `s${i % 4}` }), due: i % 3 === 0 ? due : null,
    })),
  });
  return b.seed;
}

// Recording a trace copies all rows at every step and would be measured along with them.
test.use({ seed: bigSeed(), trace: 'off' });
test.setTimeout(60_000);

test('2000 tasks stay smooth', async ({ page, open }) => {
  await open('#/project/big');
  await expect(page.locator('[data-task-id]')).toHaveCount(2000, { timeout: 20_000 });
  /** The longest the page was blocked while something ran, and the time until it was drawn. */
  const measure = async (work: () => Promise<void>): Promise<number> => {
    await page.evaluate(() => {
      const w = window as unknown as { gaps: number[]; stop: boolean };
      w.gaps = [];
      w.stop = false;
      let last = performance.now();
      const tick = (): void => {
        const t = performance.now();
        w.gaps.push(t - last);
        last = t;
        if (!w.stop) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await work();
    return page.evaluate(() => {
      const w = window as unknown as { gaps: number[]; stop: boolean };
      w.stop = true;
      return Math.round(Math.max(...w.gaps));
    });
  };
  const times = {
    keys: await measure(async () => { for (let i = 0; i < 20; i++) await page.keyboard.press('j'); }),
    scroll: await measure(async () => {
      await page.mouse.move(700, 400);
      for (let i = 0; i < 15; i++) await page.mouse.wheel(0, 900);
    }),
    drag: await measure(async () => {
      const at = page.locator('[data-task-id]:hover');
      const box = (await at.boundingBox())!;
      await page.mouse.move(700, box.y + 20);
      await page.mouse.down();
      for (let y = 200; y < 600; y += 20) await page.mouse.move(700, y);
      await page.keyboard.press('Escape');
      await page.mouse.up();
    }),
    complete: await measure(async () => {
      await page.locator('[data-task-id]:hover').getByRole('checkbox').click();
      await expect(page.locator('[data-task-id]')).not.toHaveCount(2000);
    }),
    selectAll: await measure(async () => {
      await page.keyboard.press('Control+a');
      await expect(page.getByRole('toolbar')).toContainText('selected');
    }),
  };
  console.log('longest frame in ms', JSON.stringify(times));
  // Generous, because several test runs share this machine.
  expect(Math.max(...Object.values(times))).toBeLessThan(700);
});
