import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { createServer } from '@todoer/server';
import type { BulkDeleteAnswer } from '../src/markdown-folder.ts';
import { splitRev } from '../src/rev.ts';
import { QUIET, Setup, setup } from './helpers.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (s: Setup, name: string) => splitRev(s.read(name)).text.replace(/\n\n---/, '\n---');

describe('writing', () => {
  test('one file per active project, with a guide', async () => {
    const s = await setup();
    expect(s.files()).toEqual(['Home.md', 'Inbox.md', 'README.md', 'Work.md']);
    expect(plain(s, 'Home.md')).toBe(await s.app.rendered('home'));
    expect(s.read('README.md')).toContain('# Guide');
    expect(s.read('README.md')).toContain('Problems.md');
  });

  test('changes made in the app appear in the files', async () => {
    const s = await setup();
    await s.app.run({ type: 'task.add', title: 'New one', projectId: 'work' }, { type: 'task.complete', id: 'report' });
    await vi.waitFor(() => {
      expect(s.read('Work.md')).toContain('New one');
      expect(s.read('Work.md')).not.toContain('Write report');
    });
  });

  test('archived and deleted projects lose their file, and get it back', async () => {
    const s = await setup();
    await s.app.run({ type: 'project.archive', id: 'work' }, { type: 'project.delete', id: 'home' });
    await s.folder.settle();
    expect(s.files()).toEqual(['Inbox.md', 'README.md']);
    await s.app.run({ type: 'project.unarchive', id: 'work' });
    await s.folder.settle();
    expect(s.read('Work.md')).toContain('Write report');
  });

  test('names are safe, and clashes get a number', async () => {
    const s = await setup();
    await s.app.run(
      ...['HOME', 'con', 'a/b: c?', 'README', 'Problems', 'Ends with dot.', '???'].map((name) => ({ type: 'project.add' as const, name })),
    );
    await s.folder.settle();
    expect(s.files()).toEqual([
      'Ends with dot.md', 'HOME (2).md', 'Home.md', 'Inbox.md', 'Problems (2).md', 'Project.md', 'README (2).md', 'README.md', 'Work.md', '_con.md', 'a-b- c-.md',
    ]);
    expect(s.messages()).toEqual([]);
  });

  test('a renamed project renames its file, also when only the case changes or names are swapped', async () => {
    const s = await setup();
    await s.app.run({ type: 'project.update', id: 'home', fields: { name: 'house' } });
    await s.folder.settle();
    expect(s.files()).toEqual(['Inbox.md', 'README.md', 'Work.md', 'house.md']);
    await s.app.run({ type: 'project.update', id: 'home', fields: { name: 'HOUSE' } });
    await s.folder.settle();
    expect(s.files()).toEqual(['HOUSE.md', 'Inbox.md', 'README.md', 'Work.md']);
    await s.app.run({ type: 'project.update', id: 'home', fields: { name: 'Work' } }, { type: 'project.update', id: 'work', fields: { name: 'HOUSE' } });
    await s.folder.settle();
    const texts = s.files().filter((f) => /work|house/i.test(f)).map((f) => s.read(f));
    expect(texts).toHaveLength(2);
    expect(texts.filter((t) => t.includes('id: "home"') && t.includes('Pay rent'))).toHaveLength(1);
    expect(texts.filter((t) => t.includes('id: "work"') && t.includes('Write report'))).toHaveLength(1);
  });

  test('never writes over files that are not ours', async () => {
    const s = new Setup();
    mkdirSync(s.dir);
    s.write('README.md', 'my notes');
    s.write('Home.md', '# Something else');
    await s.start();
    expect(s.read('README.md')).toBe('my notes');
    expect(s.read('Home.md')).toBe('# Something else');
    expect(s.read('README (2).md')).toContain('# Guide');
    expect(s.read('Home (2).md')).toContain('Pay rent');
    expect(s.messages()).toEqual([]);
  });

  test('its own writes do not count as edits, and it comes to rest', async () => {
    const s = await setup();
    const sync = vi.spyOn(s.server, 'sync');
    await s.app.run({ type: 'task.add', title: 'New', projectId: 'work' });
    await vi.waitFor(() => expect(s.read('Work.md')).toContain('New'));
    await s.folder.settle();
    const text = s.read('Work.md');
    // Late reports about its own writes may cause one more look, but not a chain of them.
    await sleep(QUIET * 5);
    const calls = sync.mock.calls.length;
    await sleep(QUIET * 5);
    expect(sync.mock.calls.length).toBe(calls);
    expect(sync.mock.calls.filter(([r]) => r.deviceId.startsWith('md-') && r.patches.length > 0)).toEqual([]);
    expect(s.read('Work.md')).toBe(text);
  });
});

describe('people', () => {
  const people = async (): Promise<Setup> => {
    const s = await setup();
    await s.app.run(
      { type: 'section.update', id: 'garden', fields: { people: true } },
      { type: 'contact.add', id: 'c', personId: 'seeds', date: '2026-02-01', kind: 'met', note: 'Tea in Lisbon' },
      { type: 'task.add', id: 'next', title: 'Send slides', parentId: 'seeds' },
    );
    await s.folder.settle();
    return s;
  };

  test('have a file to read, which goes when there are none', async () => {
    const s = await people();
    expect(s.files()).toEqual(['Home.md', 'Inbox.md', 'People.md', 'README.md', 'Work.md']);
    expect(s.read('People.md')).toContain('## Home / Garden\n\n### Order seeds');
    expect(s.read('People.md')).toContain('- 2026-02-01, Met: Tea in Lisbon');
    await s.app.run({ type: 'section.update', id: 'garden', fields: { people: false } });
    await s.folder.settle();
    expect(s.files()).not.toContain('People.md');
  });

  test('edits to that file change nothing and are undone with the next change', async () => {
    const s = await people();
    await s.save('People.md', ['Tea in Lisbon', 'Coffee'], ['- Send slides', '- [x] Send slides']);
    expect(s.messages()).toEqual([]);
    expect((await s.app.state()).contacts.get('c')!.note).toBe('Tea in Lisbon');
    expect(await s.app.titles('home')).toContain('Send slides');
    await s.app.run({ type: 'contact.update', id: 'c', fields: { kind: 'call' } });
    await s.folder.settle();
    expect(s.read('People.md')).toContain('Call: Tea in Lisbon');
  });

  test('checking a person off does nothing, checking a next step off does', async () => {
    const s = await people();
    await s.save('Home.md', ['- [ ] Order seeds', '- [x] Order seeds']);
    expect(await s.app.titles('home')).toContain('Order seeds');
    expect(s.read('Home.md')).toContain('- [ ] Order seeds');
    expect(s.messages()).toEqual([]);
    await s.save('Home.md', ['- [ ] Send slides', '- [x] Send slides']);
    expect(await s.app.titles('home')).not.toContain('Send slides');
    expect(s.read('People.md')).not.toContain('Send slides');
  });

  test('a project or file called People stays', async () => {
    const s = await setup();
    s.write('People.md', 'my own notes');
    await s.app.run({ type: 'project.add', name: 'People' }, { type: 'section.update', id: 'garden', fields: { people: true } });
    await s.folder.settle();
    expect(s.read('People.md')).toBe('my own notes');
    const texts = s.files().filter((f) => f.startsWith('People (')).map((f) => s.read(f));
    expect(texts.filter((t) => t.includes('name: "People"'))).toHaveLength(1);
    expect(texts.filter((t) => t.includes('### Order seeds'))).toHaveLength(1);
  });
});

describe('edits', () => {
  test('are noticed, applied and the file is rewritten with ids and a new rev', async () => {
    const s = await setup();
    const { rev } = splitRev(s.read('Home.md'));
    s.edit('Home.md', ['Pay rent (p1)', 'Pay the rent (p2)'], ['- [ ] Plan trip', '- [ ] Buy milk (due: 2026-05-01)\n- [ ] Plan trip']);
    // Without settle(): the watcher has to notice.
    await vi.waitFor(async () => expect(await s.app.titles('home')).toContain('Buy milk'));
    await s.folder.settle();
    expect((await s.app.task('Pay the rent'))).toMatchObject({ id: 'rent', priority: 2 });
    expect(s.read('Home.md')).toMatch(/Buy milk \(due: 2026-05-01\) <!-- t:\w+ -->/);
    expect(splitRev(s.read('Home.md')).rev).not.toBe(rev);
    expect(plain(s, 'Home.md')).toBe(await s.app.rendered('home'));
    expect(s.files()).not.toContain('Problems.md');
  });

  test('complete, delete and rename a project', async () => {
    const s = await setup();
    await s.save('Home.md', ['- [ ] Pay rent', '- [x] Pay rent'], [/- \[ \] Order seeds.*\n/, ''], ['name: "Home"', 'name: "Casa"']);
    expect((await s.app.task('Pay rent'))!.due!.date > '2026-04-01').toBe(true);
    expect((await s.app.state()).completions.size).toBe(1);
    expect(await s.app.titles('home')).not.toContain('Order seeds');
    expect(s.files()).toEqual(['Casa.md', 'Inbox.md', 'README.md', 'Work.md']);
    expect(s.read('Casa.md')).toContain('name: "Casa"');
  });

  test('wait until all files have been quiet, then are handled together', async () => {
    const s = await setup({ quietMs: 400 });
    const line = /- \[ \] Write report.*\n/.exec(s.read('Work.md'))![0];
    s.edit('Work.md', [line, '']);
    await sleep(250);
    s.write('Inbox.md', s.read('Inbox.md') + `\n${line}`);
    await sleep(250);
    // 500 ms after the first save, but only 250 after the last.
    expect((await s.app.task('Write report'))!.projectId).toBe('work');
    await s.folder.settle();
    expect(await s.app.task('Write report')).toMatchObject({ id: 'report', projectId: 'inbox', deleted: false });
  });

  test('a line pasted into another file later is moved, with its finished subtasks', async () => {
    const s = await setup();
    await s.app.run({ type: 'task.add', id: 'sub', title: 'Done part', parentId: 'trip' }, { type: 'task.complete', id: 'sub' });
    await s.folder.settle();
    const block = /- \[ \] Plan trip[^]*?t:hotel -->\n/.exec(s.read('Home.md'))![0];
    await s.save('Home.md', [block, '']);
    expect(await s.app.task('Plan trip')).toBeUndefined();
    s.write('Work.md', s.read('Work.md') + block.replace('Plan trip', 'Plan a trip'));
    await s.folder.settle();
    expect(s.messages()).toEqual([]);
    const { tasks } = await s.app.state();
    expect(tasks.get('trip')).toMatchObject({ title: 'Plan a trip', projectId: 'work', deleted: false });
    expect(tasks.get('hotel')).toMatchObject({ projectId: 'work', parentId: 'trip', deleted: false });
    expect(tasks.get('sub')).toMatchObject({ projectId: 'work', parentId: 'trip', deleted: false });
    expect(s.read('Work.md')).toContain('t:hotel');
  });

  test('a task deleted in the app is not brought back by a file', async () => {
    const s = await setup();
    const line = /- \[ \] Write report.*\n/.exec(s.read('Work.md'))![0];
    await s.app.run({ type: 'task.delete', id: 'report' });
    await s.folder.settle();
    s.write('Home.md', s.read('Home.md') + line);
    await s.folder.settle();
    expect(s.messages()).toEqual([expect.stringMatching(/^Home.md:\d+ There is no task with id "report"/)]);
    expect((await s.app.state()).tasks.get('report')!.deleted).toBe(true);
  });

  test('a change in the app and an edit of the file at the same moment both survive', async () => {
    const s = await setup();
    s.edit('Home.md', ['Pay rent', 'Pay the rent'], ['- [ ] Order seeds', '- [ ] Dig\n- [ ] Order seeds']);
    await s.app.run(
      { type: 'task.update', id: 'rent', fields: { priority: 3 } }, { type: 'task.update', id: 'trip', fields: { title: 'Plan holiday' } },
      { type: 'task.add', id: 'fresh', title: 'From the app', projectId: 'home' },
    );
    await s.folder.settle();
    expect(await s.app.task('Pay the rent')).toMatchObject({ id: 'rent', priority: 3 });
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'Dig', 'From the app', 'Order seeds', 'Pay the rent', 'Plan holiday']);
    expect(plain(s, 'Home.md')).toBe(await s.app.rendered('home'));
  });

  test('an edit saved just before the app writes is not overwritten', async () => {
    const s = await setup();
    const sync = s.server.sync.bind(s.server);
    // Saves the file after the folder has looked at it.
    let once = true;
    vi.spyOn(s.server, 'sync').mockImplementation((request) => {
      const reply = sync(request);
      if (once && request.deviceId.startsWith('md-')) {
        once = false;
        s.edit('Work.md', ['Write report', 'Write the report']);
      }
      return reply;
    });
    await s.app.run({ type: 'task.add', title: 'Meanwhile', projectId: 'work' });
    await s.folder.settle();
    expect(await s.app.titles('work')).toEqual(['Meanwhile', 'Write the report']);
    expect(s.read('Work.md')).toContain('Meanwhile');
  });

  test('a second save while the first is being applied counts from the first', async () => {
    const s = await setup();
    const sync = s.server.sync.bind(s.server);
    let once = true;
    vi.spyOn(s.server, 'sync').mockImplementation((request) => {
      const reply = sync(request);
      if (once && request.deviceId.startsWith('md-') && request.patches.length > 0) {
        once = false;
        s.edit('Work.md', ['- [ ] One\n', '- [ ] One changed\n'], ['- [ ] Two\n', ''], ['- [x] Three\n', '- [x] Three\n- [ ] Four\n']);
      }
      return reply;
    });
    s.write('Work.md', `${s.read('Work.md')}- [ ] One\n- [ ] Two\n- [x] Three\n`);
    await s.folder.settle();
    expect(await s.app.titles('work')).toEqual(['Four', 'One changed', 'Write report']);
    const all = [...(await s.app.state()).tasks.values()];
    expect(all.filter((t) => t.title === 'Three')).toHaveLength(1);
    expect(s.messages()).toEqual([]);
  });

  test('writing back an old copy undoes nothing', async () => {
    const s = await setup();
    const old = s.read('Home.md');
    await s.app.run({ type: 'task.update', id: 'trip', fields: { title: 'Plan holiday' } }, { type: 'task.add', title: 'Newer', projectId: 'home' });
    await s.folder.settle();
    s.write('Home.md', old);
    await s.folder.settle();
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'Newer', 'Order seeds', 'Pay rent', 'Plan holiday']);
    // An old copy with one change: only that change is applied.
    s.write('Home.md', old.replace('Pay rent', 'Pay the rent'));
    await s.folder.settle();
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'Newer', 'Order seeds', 'Pay the rent', 'Plan holiday']);
    expect(s.read('Home.md')).toContain('Newer');
  });

  test.each([['missing', ''], ['unknown', 'rev: 0123456789ab\n']])('a file whose rev is %s deletes nothing', async (_, rev) => {
    const s = await setup();
    s.write('Home.md', `---\nid: "home"\nname: "Home"\n${rev}---\n\n- [ ] Pay the rent <!-- t:rent -->\n- [ ] Extra\n`);
    await s.folder.settle();
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'Extra', 'Order seeds', 'Pay the rent', 'Plan trip']);
    expect(s.messages()).toEqual([]);
    expect(s.read('Home.md')).toContain('Plan trip');
  });

  test('reads UTF-16 and Windows line breaks, and refuses other encodings', async () => {
    const s = await setup();
    const text = s.read('Work.md').replace('Write report', 'Café').replace(/\n/g, '\r\n');
    writeFileSync(join(s.dir, 'Work.md'), Buffer.from(`\uFEFF${text}`, 'utf16le'));
    await s.folder.settle();
    expect(await s.app.titles('work')).toEqual(['Café']);
    writeFileSync(join(s.dir, 'Work.md'), Buffer.from(s.read('Work.md').replace('Café', 'Cafés'), 'latin1'));
    await s.folder.settle();
    expect(await s.app.titles('work')).toEqual(['Café']);
    expect(s.messages()).toEqual(['Work.md:1 The file is not saved as UTF-8, so it was not read']);
  });

  test('a too long title is reported instead of blocking other changes', async () => {
    const s = await setup();
    s.edit('Home.md', ['Pay rent', 'Pay the rent']);
    s.edit('Work.md', ['Write report', 'x'.repeat(20_001)]);
    await s.folder.settle();
    expect(await s.app.titles('home')).toContain('Pay the rent');
    expect(s.messages()).toEqual(['Work.md:7 The title is longer than 20000 characters']);
  });

  test('changes the server refuses are reported and can be tried again', async () => {
    const s = await setup();
    const sync = s.server.sync.bind(s.server);
    const spy = vi.spyOn(s.server, 'sync').mockImplementation((request) => {
      if (request.patches.length > 0) throw Object.assign(new Error('Patch 0: bad'), { status: 400 });
      return sync(request);
    });
    await s.save('Work.md', ['Write report', 'Write it']);
    expect(s.messages()).toEqual(['Work.md:1 Nothing was applied: Patch 0: bad']);
    expect(s.read('Work.md')).toContain('Write it');
    spy.mockRestore();
    s.write('Work.md', `${s.read('Work.md')}\n`);
    await s.folder.settle();
    expect(await s.app.titles('work')).toEqual(['Write it']);
    expect(s.messages()).toEqual([]);
  });
});

describe('problems', () => {
  test('are listed with file and line, the file is left alone, and correct lines are applied', async () => {
    const s = await setup();
    s.edit('Home.md', ['Pay rent (p1)', 'Pay rent (p7)'], ['Plan trip', 'Plan a trip'], [/- \[ \] Order seeds.*\n/, '- [ ] Dig\n']);
    const mine = s.read('Home.md');
    await s.folder.settle();
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'Dig', 'Order seeds', 'Pay rent', 'Plan a trip']);
    expect(s.messages()).toEqual([
      'Home.md:1 Removed lines were not deleted because of other errors: "Order seeds"',
      'Home.md:7 (p7) is not a priority; use p1 to p4',
    ]);
    expect(s.read('Problems.md')).toContain('## Home.md');
    expect(s.read('Problems.md')).toContain('- Line 7: (p7) is not a priority');
    expect(s.read('Home.md').split('\n')[6]).toContain('(p7)');

    // Changes in the app do not overwrite it either.
    await s.app.run({ type: 'task.add', title: 'Later', projectId: 'home' });
    await s.folder.settle();
    expect(s.read('Home.md')).toBe(mine);

    await s.save('Home.md', ['(p7)', '(p2)']);
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'Dig', 'Later', 'Pay rent', 'Plan a trip']);
    expect((await s.app.task('Pay rent'))!.priority).toBe(2);
    expect(s.files()).not.toContain('Problems.md');
    expect(plain(s, 'Home.md')).toBe(await s.app.rendered('home'));
  });

  test('nothing is done twice while a file still has an error', async () => {
    const s = await setup();
    const rent = /- \[ \] Pay rent.*\n/.exec(s.read('Home.md'))![0];
    s.edit('Home.md',
      ['- [ ] Pay rent', '- [x] Pay rent'], ['- [ ] Plan trip', '- [x] Already done\n- [ ] Call (due: tomorrow)\n- [ ] Plan trip'],
      ['Order seeds', 'Order seeds (p9)']);
    // A copy of a line, id included, and a new line with a subtask.
    s.write('Home.md', `${s.read('Home.md')}- [ ] Parent\n  - [ ] Child\n${rent.replace(/ \(due.*\) /, ' ')}`);
    await s.folder.settle();
    const first = await s.app.state();
    const due = first.tasks.get('rent')!.due!.date;
    expect(due).not.toBe('2026-04-01');
    expect(first.completions.size).toBe(1);

    // In the app: undo or change several of those things while the file is still broken.
    const call = (await s.app.task('Call'))!;
    await s.app.run({ type: 'task.update', id: call.id, fields: { title: 'Call Ann', due: null } });
    await s.save('Home.md', [/$/, '\n']);
    await s.save('Home.md', ['Book hotel', 'Book the hotel']);
    await s.folder.stop();
    await s.open();
    await s.folder.settle();
    expect(s.messages()).toEqual([expect.stringMatching(/\(p9\) is not a priority/)]);
    await s.save('Home.md', ['(p9)', '(p3)']);

    expect(s.messages()).toEqual([]);
    const state = await s.app.state();
    expect(state.completions.size).toBe(1);
    expect(state.tasks.get('rent')!.due!.date).toBe(due);
    expect(await s.app.titles('home')).toEqual(['Book the hotel', 'Call Ann', 'Child', 'Order seeds', 'Parent', 'Pay rent', 'Pay rent', 'Plan trip']);
    expect([...state.tasks.values()].filter((t) => t.title === 'Already done' && !t.deleted)).toHaveLength(1);
    expect((await s.app.task('Call Ann'))!.due).toBeNull();
    expect(plain(s, 'Home.md')).toBe(await s.app.rendered('home'));
  });

  test('a file without rev and with an error deletes nothing afterwards either', async () => {
    const s = await setup();
    s.write('Home.md', '---\nid: "home"\nname: "Home"\n---\n- [ ] Pay rent (p8) <!-- t:rent -->\n- [ ] One\n- [ ] Two\n');
    await s.folder.settle();
    await s.save('Home.md', ['(p8)', '(p2)'], ['- [ ] Two\n', '']);
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'One', 'Order seeds', 'Pay rent', 'Plan trip', 'Two']);
    expect(s.messages()).toEqual([]);
  });

  test('deleting a file drops the edits in it, never the project', async () => {
    const s = await setup();
    await s.save('Home.md', ['Pay rent (p1)', 'Pay rent (p7)']);
    expect(s.files()).toContain('Problems.md');
    rmSync(join(s.dir, 'Home.md'));
    rmSync(join(s.dir, 'README.md'));
    await s.folder.settle();
    expect(s.files()).toEqual(['Home.md', 'Inbox.md', 'README.md', 'Work.md']);
    expect(plain(s, 'Home.md')).toBe(await s.app.rendered('home'));
    rmSync(s.dir, { recursive: true });
    await s.folder.settle();
    expect(s.files()).toEqual(['Home.md', 'Inbox.md', 'README.md', 'Work.md']);
    // The watcher looks at the new folder.
    s.edit('Work.md', ['Write report', 'Write it']);
    await vi.waitFor(async () => expect(await s.app.titles('work')).toEqual(['Write it']), { timeout: 3000 });
    expect((await s.app.state()).projects.get('home')!.deleted).toBe(false);
  });

  test('an emptied or half-written file deletes nothing', async () => {
    const s = await setup();
    const text = s.read('Home.md');
    for (const cut of ['', text.slice(0, 30), text.slice(0, 120), text.slice(0, text.indexOf('## Garden'))]) {
      s.write('Home.md', cut.trimEnd());
      await s.folder.settle();
      expect(await s.app.titles('home')).toEqual(['Book hotel', 'Order seeds', 'Pay rent', 'Plan trip']);
      expect(s.read('Home.md')).toBe(cut.trimEnd());
      expect(s.messages().length).toBeGreaterThan(0);
    }
    s.write('Home.md', text);
    await s.folder.settle();
    expect(s.messages()).toEqual([]);
  });

  test('copies and unknown files are reported, and hold back deletes when they may hold tasks', async () => {
    const s = await setup();
    s.write('Home copy.md', s.read('Home.md').replace('Pay rent', 'Changed'));
    s.write('Shopping.md', '- [ ] Milk\n');
    s.write('Notes.md', 'Just notes');
    await s.save('Work.md', [/- \[ \] Write report.*\n/, '']);
    expect(s.messages()).toEqual([
      'Home copy.md:1 Another file already holds the project "Home", so this copy is ignored',
      expect.stringMatching(/^Shopping.md:1 This file belongs to no project/),
      'Work.md:1 Removed lines were not deleted because of other errors: "Write report"',
    ]);
    expect(await s.app.titles('home')).toContain('Pay rent');
    expect(await s.app.titles('work')).toEqual(['Write report']);
    rmSync(join(s.dir, 'Home copy.md'));
    rmSync(join(s.dir, 'Shopping.md'));
    await s.folder.settle();
    expect(await s.app.titles('work')).toEqual([]);
    expect(s.messages()).toEqual([]);
    expect(s.read('Notes.md')).toBe('Just notes');
  });

  test('a file renamed by hand still counts, and gets its name back', async () => {
    const s = await setup();
    renameSync(join(s.dir, 'Home.md'), join(s.dir, 'My house.md'));
    await s.save('My house.md', ['Pay rent', 'Pay the rent']);
    await s.folder.settle();
    expect(await s.app.titles('home')).toContain('Pay the rent');
    expect(s.files()).toEqual(['Home.md', 'Inbox.md', 'README.md', 'Work.md']);
  });

  test('an editor that saves under the old name after the project was renamed loses nothing', async () => {
    const s = await setup();
    const text = s.read('Home.md');
    await s.app.run({ type: 'project.update', id: 'home', fields: { name: 'House' } });
    await s.folder.settle();
    s.write('Home.md', text.replace('Pay rent', 'Pay the rent'));
    await s.folder.settle();
    expect(await s.app.titles('home')).toContain('Pay the rent');
    expect(s.files()).toEqual(['House.md', 'Inbox.md', 'README.md', 'Work.md']);
    expect(s.read('House.md')).toContain('Pay the rent');
  });

  test('changing the id is refused', async () => {
    const s = await setup();
    await s.save('Home.md', ['id: "home"', 'id: "work"'], ['Pay rent', 'Pay the rent']);
    expect(s.messages()).toEqual([expect.stringMatching(/project id was changed/)]);
    expect(await s.app.titles()).not.toContain('Pay the rent');
  });
});

describe('deleting many tasks', () => {
  const big = async (confirmBulkDelete?: () => Promise<BulkDeleteAnswer>) => {
    const s = await setup(confirmBulkDelete && { confirmBulkDelete });
    await s.app.run(...Array.from({ length: 12 }, (_, i) => ({ type: 'task.add' as const, title: `Job ${i}`, projectId: 'work' })));
    await s.folder.settle();
    s.edit('Home.md', ['Pay rent', 'Pay the rent']);
    await s.save('Work.md', [/(- \[ \] Job \d+ .*\n){9}/, ''], ['Write report', 'Write it']);
    return s;
  };

  test('waits without an answer, while other files are applied', async () => {
    const s = await big();
    expect(await s.app.titles('work')).toHaveLength(13);
    expect(await s.app.titles('work')).toContain('Write report');
    expect(await s.app.titles('home')).toContain('Pay the rent');
    expect(s.folder.status().problems).toEqual([expect.objectContaining({ file: 'Work.md', needsConfirmation: true })]);
  });

  test('goes ahead when confirmed, asking once', async () => {
    const ask = vi.fn(async (): Promise<BulkDeleteAnswer> => 'delete');
    const s = await big(ask);
    await vi.waitFor(async () => expect(await s.app.titles('work')).toHaveLength(4));
    await s.folder.settle();
    expect(await s.app.titles('work')).toContain('Write it');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith({ file: 'Work.md', message: expect.stringMatching(/delete 9 of 13 tasks/) });
    expect(s.messages()).toEqual([]);
  });

  test('puts the file back when refused', async () => {
    const s = await big(async () => 'restore');
    await vi.waitFor(() => expect(s.read('Work.md')).toContain('Job 3'));
    await s.folder.settle();
    expect(await s.app.titles('work')).toHaveLength(13);
    expect(await s.app.titles('work')).toContain('Write report');
    expect(s.messages()).toEqual([]);
  });

  test('does not ask again after "later", until the file changes', async () => {
    const ask = vi.fn(async (): Promise<BulkDeleteAnswer> => 'later');
    const s = await big(ask);
    await s.app.run({ type: 'task.add', title: 'Other', projectId: 'inbox' });
    await s.folder.settle();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(s.read('Work.md')).not.toContain('Job 3');
    await s.save('Work.md', ['Write it', 'Write all']);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  });
});

describe('between runs', () => {
  test('edits made while it was closed are applied, and app changes written', async () => {
    const s = await setup();
    await s.folder.stop();
    s.edit('Home.md', ['Pay rent', 'Pay the rent']);
    await s.app.run({ type: 'task.update', id: 'report', fields: { title: 'Report' } }, { type: 'task.update', id: 'trip', fields: { title: 'Trip' } });
    await s.open();
    await s.folder.settle();
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'Order seeds', 'Pay the rent', 'Trip']);
    expect(s.read('Work.md')).toContain('Report');
  });

  test('stopping writes the last changes', async () => {
    const s = await setup();
    await s.app.run({ type: 'task.add', title: 'Last', projectId: 'work' });
    await s.folder.stop();
    expect(s.read('Work.md')).toContain('Last');
    expect(() => s.server.sync({ deviceId: 'x', cursor: 0, patches: [] })).not.toThrow();
  });

  test('lost sync state: unedited files are updated, edited ones never delete', async () => {
    const s = await setup();
    await s.folder.stop();
    rmSync(join(s.root, 'state'), { recursive: true });
    await s.app.run({ type: 'task.update', id: 'trip', fields: { title: 'Trip' } }, { type: 'task.add', title: 'Extra', projectId: 'work' });
    s.edit('Work.md', [/- \[ \] Write report.*\n/, '- [ ] Mine\n']);
    await s.open();
    await s.folder.settle();
    expect(s.files()).toEqual(['Home.md', 'Inbox.md', 'README.md', 'Work.md']);
    expect(await s.app.titles('home')).toContain('Trip');
    expect(await s.app.titles('work')).toEqual(['Extra', 'Mine', 'Write report']);
    expect(s.messages()).toEqual([]);
  });

  test('a crash between sending and finishing does nothing twice', async () => {
    const s = await setup();
    const sync = s.server.sync.bind(s.server);
    let crash = true;
    const spy = vi.spyOn(s.server, 'sync').mockImplementation((request) => {
      const reply = sync(request);
      if (request.patches.length > 0 && request.deviceId.startsWith('md-') && crash) throw new Error('crashed');
      return reply;
    });
    s.edit('Home.md', ['- [ ] Pay rent', '- [x] Pay rent'], ['- [ ] Plan trip', '- [ ] New\n- [ ] Plan trip']);
    await expect(s.folder.settle()).rejects.toThrow('crashed');
    expect(JSON.parse(readFileSync(join(s.root, 'state', 'state.json'), 'utf8')).pending.length).toBeGreaterThan(0);
    await s.folder.stop();
    crash = false;
    spy.mockRestore();
    await s.open();
    await s.folder.settle();
    expect((await s.app.state()).completions.size).toBe(1);
    expect(await s.app.titles('home')).toEqual(['Book hotel', 'New', 'Order seeds', 'Pay rent', 'Plan trip']);
    expect(plain(s, 'Home.md')).toBe(await s.app.rendered('home'));
    expect(s.messages()).toEqual([]);
  });

  test('with another database the files are left alone', async () => {
    const s = await setup();
    await s.folder.stop();
    const text = s.read('Home.md');
    const empty = await createServer({ dbPath: ':memory:', port: 0, host: '127.0.0.1' });
    await s.open({ server: empty });
    await s.folder.settle();
    await s.folder.stop();
    await empty.close();
    expect(s.read('Home.md')).toBe(text);
  });
});

test('reports a folder that cannot be used, and recovers', async () => {
  const s = await setup();
  await s.folder.stop();
  rmSync(s.dir, { recursive: true });
  writeFileSync(s.dir, 'a file');
  const statuses: (string | null)[] = [];
  await s.open({ onStatus: (status) => statuses.push(status.error) });
  await expect(s.folder.settle()).rejects.toThrow();
  expect(statuses.at(-1)).toMatch(/EEXIST/);
  rmSync(s.dir);
  await s.folder.settle();
  expect(existsSync(join(s.dir, 'Home.md'))).toBe(true);
  expect(statuses.at(-1)).toBeNull();
});

test('random edits in the app and in the files at the same time all survive', async () => {
  const s = await setup({ quietMs: 10 });
  let seed = 7;
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const files = ['Home.md', 'Work.md', 'Inbox.md'];
  const projects = ['home', 'work', 'inbox'];
  const expected = new Set(await s.app.titles());
  let n = 0;
  for (let round = 0; round < 40; round++) {
    const inApp = async (): Promise<void> => {
      const title = `App ${round}`;
      expected.add(title);
      await s.app.run({ type: 'task.add', title, projectId: projects[random(3)]!, position: random(2) ? 'top' : 'bottom' });
    };
    const inFile = (): void => {
      n++;
      const name = files[random(3)]!;
      if (!existsSync(join(s.dir, name))) return;
      const lines = s.read(name).split('\n');
      const at = lines.flatMap((l, i) => (l.startsWith('- [ ] ') ? [i] : []));
      const line = at[random(at.length)];
      const kind = random(4);
      if (line === undefined || kind === 0) {
        expected.add(`File ${n}`);
        lines.splice(lines.length - 1, 0, `- [ ] File ${n}`);
      } else {
        const title = /^- \[ \] (.*?)(?: \((?:p|due)| <!--|$)/.exec(lines[line]!)![1]!;
        // A line with subtasks or a description is only renamed.
        const isPlain = !/^\s+/.test(lines[line + 1] ?? '');
        if (kind === 1 && isPlain) {
          expected.delete(title);
          lines.splice(line, 1);
        } else if (kind === 2 && isPlain) {
          lines.splice(6, 0, ...lines.splice(line, 1));
        } else {
          expected.delete(title);
          expected.add(`Renamed ${n}`);
          lines[line] = lines[line]!.replace(title, `Renamed ${n}`);
        }
      }
      s.write(name, lines.join('\n'));
    };
    if (random(2)) inFile();
    await inApp();
    if (random(2)) await sleep(random(30));
    if (random(2)) inFile();
    if (random(3)) await s.folder.settle();
  }
  await s.folder.settle();
  expect(s.messages()).toEqual([]);
  expect(await s.app.titles()).toEqual([...expected].sort());
  for (const [i, name] of files.entries()) expect(plain(s, name)).toBe(await s.app.rendered(projects[i]!));
}, 30_000);
