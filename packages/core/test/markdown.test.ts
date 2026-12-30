import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { diffProject, parseProject, planFolder, renderProject } from '../src/markdown.ts';
import type { DocAlert, PlanOptions } from '../src/markdown.ts';
import { applyPatches, ClockSource, emptyState, execute, isBlankName } from '../src/store.ts';
import type { Command, Ctx } from '../src/store.ts';
import type { Alert, Due, Patch, Priority, State, Task } from '../src/types.ts';

const now = { date: '2026-12-25', time: '09:20' };
const counter = (prefix: string) => {
  let n = 0;
  return () => `${prefix}${++n}`;
};
const makeCtx = (prefix = 'x'): Ctx => {
  let ms = 1_000;
  return { now, nowIso: '2026-12-25T08:20:00.000Z', clock: new ClockSource(prefix, () => ++ms), newId: counter(prefix) };
};
const run = (state: State, commands: Command[], ctx = makeCtx()) =>
  commands.reduce((s, c) => execute(s, c, ctx).state, state);

const friday: Due = { date: '2027-01-01T15:00', string: 'every friday at 3pm', recurring: true };

/** Project p: a, b(b1, b2) at the top; section s1: c, d; section s2: e. Project q: z. */
function sample(): State {
  return run(emptyState(), [
    { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true },
    { type: 'project.add', id: 'p', name: 'Home "quotes"' },
    { type: 'project.add', id: 'q', name: 'Work' },
    { type: 'section.add', id: 's1', projectId: 'p', name: 'Shop' },
    { type: 'section.add', id: 's2', projectId: 'p', name: 'Later' },
    { type: 'task.add', id: 'a', projectId: 'p', title: 'Alpha', priority: 1, deadline: '2026-12-31' },
    { type: 'task.add', id: 'b', projectId: 'p', title: 'Beta', description: 'line 1\n\nline 3' },
    { type: 'task.add', id: 'b1', parentId: 'b', title: 'Beta one' },
    { type: 'task.add', id: 'b2', parentId: 'b', title: 'Beta two' },
    { type: 'task.add', id: 'c', sectionId: 's1', title: 'Gamma', due: friday,
      alerts: [{ id: 'al1', type: 'relative', minutesBefore: 30 }] },
    { type: 'task.add', id: 'd', sectionId: 's1', title: 'Delta', due: { date: '2026-12-26', string: 'tomorrow', recurring: false } },
    { type: 'task.add', id: 'e', sectionId: 's2', title: 'Epsilon', reminder: true },
    { type: 'task.add', id: 'z', projectId: 'q', title: 'Zeta' },
  ]);
}

const SAMPLE = `---
id: "p"
name: "Home \\"quotes\\""
---

- [ ] Alpha (p1) (deadline: 2026-12-31) <!-- t:a -->
- [ ] Beta <!-- t:b -->
  > line 1
  >
  > line 3
  - [ ] Beta one <!-- t:b1 -->
  - [ ] Beta two <!-- t:b2 -->

## Shop <!-- s:s1 -->

- [ ] Gamma (due: every friday at 3pm | next: 2027-01-01T15:00) (alert: 30m) <!-- t:c -->
- [ ] Delta (due: 2026-12-26) <!-- t:d -->

## Later <!-- s:s2 -->

- [ ] Epsilon (reminder) <!-- t:e -->
`;

const state = sample();
const base = renderProject(state, 'p');

/** Replaces exactly one occurrence, so a typo in a test cannot pass unnoticed. */
function sub(text: string, from: string, to: string): string {
  expect(text.split(from).length - 1, `occurrences of ${JSON.stringify(from)}`).toBe(1);
  return text.replace(from, () => to);
}
const lineOf = (text: string, part: string) => text.split('\n').findIndex((l) => l.includes(part)) + 1;
const diff = (edited: string, s = state, options: PlanOptions = {}) =>
  diffProject(base, edited, s, now, { newId: counter('n'), ...options });
/** Diffs, applies the commands, and returns the new state. Expects no errors. */
function apply(edited: string, s = state): State {
  const { commands, errors } = diff(edited, s);
  expect(errors).toEqual([]);
  return run(s, commands);
}
const LINE = {
  a: '- [ ] Alpha (p1) (deadline: 2026-12-31) <!-- t:a -->\n',
  c: '- [ ] Gamma (due: every friday at 3pm | next: 2027-01-01T15:00) (alert: 30m) <!-- t:c -->\n',
  d: '- [ ] Delta (due: 2026-12-26) <!-- t:d -->\n',
  e: '- [ ] Epsilon (reminder) <!-- t:e -->\n',
  b1: '  - [ ] Beta one <!-- t:b1 -->\n',
  b2: '  - [ ] Beta two <!-- t:b2 -->\n',
};

describe('renderProject', () => {
  it('writes the documented format', () => {
    expect(base).toBe(SAMPLE);
  });

  it('leaves out completed, deleted and archived items, and shows open subtasks of a done parent', () => {
    const s = run(sample(), [
      { type: 'task.complete', id: 'a' }, { type: 'task.delete', id: 'd' }, { type: 'section.archive', id: 's2' },
    ]);
    const orphan = applyPatches(s, [{ type: 'task', id: 'b', fields: { completedAt: 'x' }, clock: '999999999999999-00000-z' }]);
    const text = renderProject(orphan, 'p');
    for (const gone of ['Alpha', 'Beta <!--', 'Delta', 'Later', 'Epsilon']) expect(text).not.toContain(gone);
    expect(text).toContain('\n- [ ] Beta one <!-- t:b1 -->');
    expect(diffProject(text, text, orphan, now)).toEqual({ commands: [], errors: [] });
  });

  it('keeps tasks that ended up inside each other visible', () => {
    const s = applyPatches(state, [
      { type: 'task', id: 'a', fields: { parentId: 'b' }, clock: '999999999999999-00000-z' },
      { type: 'task', id: 'b', fields: { parentId: 'a' }, clock: '999999999999999-00001-z' },
    ]);
    const text = renderProject(s, 'p');
    expect(text).toContain('t:a -->');
    expect(text).toContain('t:b -->');
  });

  it('escapes only what looks like syntax', () => {
    const titleLine = (title: string) => {
      const s = run(state, [{ type: 'task.setReminder', id: 'e', reminder: false }, { type: 'task.update', id: 'e', fields: { title } }]);
      return renderProject(s, 'p').split('\n').find((l) => l.includes('t:e -->'));
    };
    expect(titleLine('Pay (p1) now')).toBe('- [ ] Pay \\(p1) now <!-- t:e -->');
    expect(titleLine('Read (due: soon)')).toBe('- [ ] Read \\(due: soon) <!-- t:e -->');
    expect(titleLine('C:\\new (2 litres) *x* \\\\srv')).toBe('- [ ] C:\\new (2 litres) *x* \\\\srv <!-- t:e -->');
    expect(titleLine('two\nlines')).toBe('- [ ] two&#10;lines <!-- t:e -->');
  });
});

describe('parseProject', () => {
  const head = '---\nid: p\nname: Home\n---\n';
  const errorsOf = (body: string) => parseProject(head + body).errors;

  it('accepts CRLF, BOM, tabs, other bullets and a missing final newline', () => {
    const expected = parseProject(SAMPLE);
    expect(expected.errors).toEqual([]);
    const variants = [
      `\uFEFF${SAMPLE.replaceAll('\n', '\r\n')}`,
      SAMPLE.trimEnd(),
      SAMPLE.replaceAll('\n  ', '\n\t'),
      SAMPLE.replaceAll('- [ ]', '* [ ]'),
    ];
    for (const v of variants) expect(parseProject(v)).toEqual(expected);
  });

  it('reads details in any order, also after the id', () => {
    const { doc, errors } = parseProject(`${head}- [X] A b (REMINDER) (alert: 1h 30m) <!-- t:x --> (Due: tomorrow) (p2) (alert: 2026-12-31 9:00)`);
    expect(errors).toEqual([]);
    expect(doc.tasks[0]).toMatchObject({
      id: 'x', title: 'A b', done: true, priority: 2, reminder: true, due: { text: 'tomorrow', next: null },
      alerts: [{ type: 'relative', minutesBefore: 90 }, { type: 'absolute', at: '2026-12-31T09:00' }],
    });
  });

  it.each([
    ['- [ ] A (p5)', /p1 to p4/],
    ['- [ ] A (p1) (p2)', /priority is given twice/],
    ['- [ ] f(p1)', /Put a space before/],
    ['- [ ] A (due: 2026-02-30)', /not a date/],
    ['- [ ] A (due: )', /due is empty/],
    ['- [ ] A (due: friday', /Missing "\)"/],
    ['- [ ] A (due: every day | later)', /next/],
    ['- [ ] A (due: 2026-12-31 | next: 2026-12-31)', /repeating/],
    ['- [ ] A (deadline: friday)', /not a date like/],
    ['- [ ] A (alert: soon)', /not like 30m/],
    ['- [ ] A (alert: before deadline)', /not like 30m/],
    ['- [ ] A (p1) more', /comes after the details/],
    ['- [ ] A <!-- note -->', /only comment allowed/],
    ['- [ ] ', /no title/],
    ['- A', /must start with "- \[ \] "/],
    ['1. A', /must start with/],
    ['some text', /Not a task/],
    ['> text', /directly after its task/],
    ['# Title', /Only section headings/],
    ['### Sub', /Only section headings/],
    ['## A <!-- t:x -->', /only comment allowed on a heading/],
  ])('reports %j with its line number', (line, message) => {
    expect(errorsOf(`- [ ] ok\n\n${line}\n`)).toEqual([{ line: 7, message: expect.stringMatching(line.startsWith('>') ? /Indent/ : message) }]);
  });

  it('the example in the guide for agents is valid and written exactly as the app writes it', () => {
    const guide = readFileSync(new URL('../../../docs/markdown-format.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    const example = /```markdown\n(---\n[^]*?)```/.exec(guide)![1]!;
    const { doc, errors } = parseProject(example);
    expect(errors).toEqual([]);
    const s = run(emptyState(), [
      { type: 'project.add', id: doc.id!, name: doc.name! },
      ...diffProject('', example.replace(/ <!--.*-->/g, ''), run(emptyState(), [{ type: 'project.add', id: doc.id!, name: doc.name! }]), now, { newId: counter('n') }).commands,
    ]);
    const strip = (t: string) => t.replace(/ <!--.*-->/g, '');
    expect(strip(renderProject(s, doc.id!))).toBe(strip(example));
  });

  it('reports everything below a faulty line instead of attaching it elsewhere', () => {
    expect(errorsOf('- [ ] A\n- [ ] B (p9)\n  > note\n  - [ ] C\n    - [ ] D\n- [ ] E\n').map((e) => e.line)).toEqual([6, 7, 8, 9]);
    expect(errorsOf('- [ ] A\n### B\n- [ ] C\n## D\n- [ ] E\n').map((e) => e.line)).toEqual([6, 7]);
  });

  it('reports front matter problems', () => {
    expect(parseProject('').errors).toHaveLength(1);
    expect(parseProject('- [ ] A').errors).toMatchObject([{ line: 1 }]);
    expect(parseProject('---\nid: p\n---\n').errors[0]!.message).toMatch(/needs a name/);
    expect(parseProject('---\nid: p\nname: x\nfoo: 1\n---\n').errors).toMatchObject([{ line: 4 }]);
    const open = parseProject('---\nid: p\nname: x\n- [ ] A\n');
    expect(open.errors[0]!.message).toMatch(/not closed/);
    expect(open.doc.tasks).toHaveLength(1);
  });
});

describe('diffProject', () => {
  it('turns single edits into single commands', () => {
    const cases: [string, Command[]][] = [
      [base, []],
      [base.replaceAll('\n', '\r\n'), []],
      [sub(base, 'Alpha (p1)', 'Alpha two (p2)'), [{ type: 'task.update', id: 'a', fields: { title: 'Alpha two', priority: 2 } }]],
      [sub(base, 'line 3', 'line 4'), [{ type: 'task.update', id: 'b', fields: { description: 'line 1\n\nline 4' } }]],
      [sub(base, '(deadline: 2026-12-31)', '(deadline: 2026-12-31 9:00)'), [{ type: 'task.update', id: 'a', fields: { deadline: '2026-12-31T09:00' } }]],
      [sub(base, ' (deadline: 2026-12-31)', ''), [{ type: 'task.update', id: 'a', fields: { deadline: null } }]],
      [sub(base, ' (reminder)', ''), [{ type: 'task.setReminder', id: 'e', reminder: false }]],
      [sub(base, '- [ ] Alpha', '- [x] Alpha'), [{ type: 'task.complete', id: 'a' }]],
      [sub(base, LINE.a, ''), [{ type: 'task.delete', id: 'a' }]],
      [sub(base, '## Shop', '## Shops'), [{ type: 'section.update', id: 's1', fields: { name: 'Shops' } }]],
      [sub(base, '"Home \\"quotes\\""', 'Casa'), [{ type: 'project.update', id: 'p', fields: { name: 'Casa' } }]],
    ];
    for (const [edited, commands] of cases) expect(diff(edited)).toEqual({ commands, errors: [] });
  });

  it('adds lines without an id, with their subtasks, in place', () => {
    const edited = sub(base, LINE.c, `${LINE.c}- [ ] New (p2) (due: 2027-01-05) (alert: 1h)\n  > why\n  - [ ] Sub\n`);
    const text = renderProject(apply(edited), 'p');
    expect(text).toMatch(/t:c -->\n- \[ \] New \(p2\) \(due: 2027-01-05\) \(alert: 1h\) <!-- t:n\d+ -->\n  > why\n  - \[ \] Sub <!-- t:n\d+ -->\n- \[ \] Delta/);
  });

  it('adds a section with tasks, and moves existing tasks into it', () => {
    const edited = sub(sub(base, LINE.d, ''), '## Later', `## Fresh\n\n${LINE.d}- [ ] New\n\n## Later`);
    expect(diff(edited).commands.map((c) => c.type)).toEqual(['section.add', 'task.move', 'task.add']);
    expect(renderProject(apply(edited), 'p')).toMatch(/## Fresh <!-- s:n\d+ -->\n\n- \[ \] Delta .*t:d -->\n- \[ \] New .*\n\n## Later/);
  });

  it('a checked new line is added and completed', () => {
    const s = apply(`${base}- [x] Did it\n`);
    expect([...s.tasks.values()].find((t) => t.title === 'Did it')!.completedAt).not.toBeNull();
  });

  it('moves instead of deleting and adding', () => {
    const toSection = sub(sub(base, LINE.a, ''), LINE.e, LINE.e + LINE.a);
    expect(diff(toSection).commands).toEqual([
      { type: 'task.move', id: 'a', projectId: 'p', sectionId: 's2', parentId: null, position: { after: 'e' } },
    ]);
    const toParent = sub(sub(base, LINE.a, ''), LINE.b2, `  ${LINE.a}${LINE.b2}`);
    expect(diff(toParent).commands).toEqual([
      { type: 'task.move', id: 'a', projectId: 'p', parentId: 'b', position: { after: 'b1' } },
    ]);
    const reordered = sub(sub(base, LINE.c, ''), LINE.d, LINE.d + LINE.c);
    expect(diff(reordered).commands).toHaveLength(1);
    for (const edited of [toSection, toParent, reordered]) expect(renderProject(apply(edited), 'p')).toBe(edited);
  });

  it('swaps a parent and its child', () => {
    const edited = sub(sub(sub(base, LINE.b1, ''), '- [ ] Beta <!-- t:b -->\n  > line 1\n  >\n  > line 3\n',
      '- [ ] Beta one <!-- t:b1 -->\n  - [ ] Beta <!-- t:b -->\n    > line 1\n    >\n    > line 3\n'), LINE.b2, `  ${LINE.b2}`);
    expect(renderProject(apply(edited), 'p')).toBe(edited);
  });

  it('removing a heading keeps its tasks', () => {
    const s = apply(sub(base, '## Later <!-- s:s2 -->\n\n', ''));
    expect(s.sections.get('s2')!.deleted).toBe(true);
    expect(s.tasks.get('e')).toMatchObject({ deleted: false, sectionId: 's1' });
  });

  it('removing a parent but keeping a child lifts the child', () => {
    const s = apply(sub(sub(base, '- [ ] Beta <!-- t:b -->\n  > line 1\n  >\n  > line 3\n', ''), LINE.b1 + LINE.b2, '- [ ] Beta one <!-- t:b1 -->\n'));
    expect(s.tasks.get('b')!.deleted).toBe(true);
    expect(s.tasks.get('b2')!.deleted).toBe(true);
    expect(s.tasks.get('b1')).toMatchObject({ deleted: false, parentId: null });
  });

  it('a copied line becomes a new task and the original stays put', () => {
    const above = sub(base, LINE.e, `${LINE.e.replace('Epsilon', 'Copy')}${LINE.e}`);
    const { commands, errors } = diff(above);
    expect(errors).toEqual([]);
    expect(commands).toMatchObject([{ type: 'task.add', title: 'Copy', sectionId: 's2', position: { before: 'e' } }]);
    const block = '- [ ] Beta <!-- t:b -->\n  > line 1\n  >\n  > line 3\n' + LINE.b1 + LINE.b2;
    const copied = diff(sub(base, block, block.replace('Beta <', 'Copy <') + block)).commands;
    expect(copied.map((c) => c.type)).toEqual(['task.add', 'task.add', 'task.add']);
  });

  it('a line that lost its id comment is still the same task', () => {
    expect(diff(sub(base, ' <!-- t:a -->', ''))).toEqual({ commands: [], errors: [] });
    expect(diff(sub(base, ' <!-- s:s1 -->', ''))).toEqual({ commands: [], errors: [] });
  });

  it('lines with the same title that lost their ids are still the same tasks', () => {
    const s = run(sample(), [
      { type: 'task.add', id: 'x1', sectionId: 's1', title: 'Call', due: friday },
      { type: 'task.add', id: 'x2', sectionId: 's1', title: 'Call', priority: 2 },
      { type: 'task.add', id: 'x3', sectionId: 's2', title: 'Call', priority: 2 },
      { type: 'section.add', id: 's3', projectId: 'p', name: 'Later' },
      { type: 'task.add', id: 'x4', sectionId: 's3', title: 'Call' },
    ]);
    const text = renderProject(s, 'p');
    const bare = text.replace(/ <!--.*-->/g, '');
    expect(diffProject(text, bare, s, now)).toEqual({ commands: [], errors: [] });
    // x2 is dropped and x4 edited: the exact matches keep their task, what is left pairs up in order.
    const edited = sub(bare, '- [ ] Call (p2)\n\n## Later\n\n- [ ] Epsilon', '\n## Later\n\n- [ ] Epsilon').replace(/- \[ \] Call\n$/, '- [ ] Call (p3)\n');
    const { commands, errors } = diffProject(text, edited, s, now);
    expect(errors).toEqual([]);
    const after = renderProject(run(s, commands), 'p');
    expect(after.replace(/ <!--.*-->/g, '')).toBe(edited);
    for (const id of ['x1', 'x3']) expect(after).toContain(`t:${id} -->`);
    expect(commands.some((c) => c.type === 'task.add')).toBe(false);
  });

  it('removing a task keeps an open task that hangs below it by a finished subtask', () => {
    const s = run(state, [{ type: 'task.complete', id: 'b1' }, { type: 'task.add', id: 'deep', parentId: 'b1', title: 'Deep' }]);
    const text = renderProject(s, 'p');
    expect(text).toContain('\n- [ ] Deep <!-- t:deep -->');
    const edited = sub(sub(text, '- [ ] Beta <!-- t:b -->\n  > line 1\n  >\n  > line 3\n', ''), LINE.b2, '');
    const { commands, errors } = diffProject(text, edited, s, now);
    expect(run(s, commands).tasks.get('deep')!.deleted).toBe(false);
    expect(errors).toMatchObject([{ message: expect.stringMatching(/"Beta" was not deleted/) }]);
  });

  it('refuses ids it does not know', () => {
    const { commands, errors } = diff(`${base}- [ ] Made up <!-- t:nope -->\n  - [ ] Child\n`);
    expect(commands).toEqual([]);
    expect(errors.map((e) => e.line)).toEqual([lineOf(base, 't:e') + 1, lineOf(base, 't:e') + 2]);
  });

  it('never replaces a description it could not read completely', () => {
    const description = '  > line 1\n  >\n  > line 3\n';
    for (const broken of ['> line 1\n>\n> line 3\n', '  line 1\n  line 3\n', 'line 1\n', '  - line 1\n  - line 3\n', '  ### line 1\n']) {
      const { commands, errors } = diff(sub(sub(base, description, broken), 'Beta <', 'Beta 2 <'));
      expect(commands).toEqual([{ type: 'task.update', id: 'b', fields: { title: 'Beta 2' } }]);
      expect(errors.length).toBeGreaterThan(0);
    }
    const added = `${base}- [ ] New\nplain text\n- [ ] Other\n`;
    expect(diff(added)).toMatchObject({
      commands: [{ type: 'task.add', title: 'Other' }],
      errors: [{ line: lineOf(added, '] New') }, { line: lineOf(added, 'plain') }],
    });
  });

  it('does not add new lines again when a file with an error is fixed and saved', () => {
    const body = '- [ ] Egg\n- [ ] Egg\n- [ ] New (p2) (due: tomorrow)\n  > why\n  - [ ] Sub (due: every monday)\n\n## Extra\n\n- [ ] In extra\n';
    const broken = sub(`${base}${body}`, 'Alpha (p1)', 'Alpha (p9)');
    const first = diff(broken);
    expect(first.errors).toHaveLength(1);
    const s = run(state, first.commands);
    const fixed = broken.replace('Alpha (p9)', 'Alpha (p2)');
    const second = diffProject(base, `${fixed}- [ ] Later line\n`, s, now, { newId: counter('m') });
    expect(second.errors).toEqual([]);
    expect(second.commands.filter((c) => c.type.endsWith('.add'))).toMatchObject([{ title: 'Later line' }]);
    const text = renderProject(run(s, second.commands), 'p').replace(/ <!--.*-->/g, '');
    for (const [part, times] of [['] Egg', 2], ['] New', 1], ['] Sub', 1], ['## Extra', 1], ['] In extra', 1]] as const) {
      expect(text.split(part).length - 1, part).toBe(times);
    }
  });

  it('does not take a task that differs from a new line for that line', () => {
    const s = run(state, [
      { type: 'task.add', id: 'app', projectId: 'p', title: 'Milk', due: friday }, { type: 'section.add', id: 's9', projectId: 'p', name: 'Old' },
      { type: 'task.add', id: 'old', sectionId: 's9', title: 'Bread' }, { type: 'section.archive', id: 's9' },
    ]);
    expect(diff(`${base}- [ ] Milk\n- [ ] Bread\n`, s).commands).toMatchObject([{ type: 'task.add', title: 'Milk' }, { type: 'task.add', title: 'Bread' }]);
  });

  it('gives reminders no due date', () => {
    const kept = apply(sub(base, '(due: 2026-12-26)', '(due: 2026-12-26) (reminder)')).tasks.get('d')!;
    expect(kept).toMatchObject({ reminder: true, due: null });
    expect(apply(sub(base, 'Epsilon (reminder)', 'Epsilon (due: 2026-12-30)')).tasks.get('e')).toMatchObject({
      reminder: false, due: { date: '2026-12-30' },
    });
    expect(apply(sub(base, 'Epsilon (reminder)', 'Epsilon (deadline: 2026-12-30) (reminder)')).tasks.get('e')).toMatchObject({
      reminder: true, due: null, deadline: '2026-12-30',
    });
    for (const edited of [
      sub(base, 'Epsilon (reminder)', 'Epsilon (due: 2026-12-30) (reminder)'),
      sub(base, LINE.e, `${LINE.e}- [ ] New (due: tomorrow) (reminder)\n`),
    ]) {
      expect(diff(edited)).toMatchObject({ commands: [], errors: [{ message: expect.stringContaining('A reminder has no due date') }] });
    }
  });

  describe('due dates', () => {
    const dueAfter = (from: string, to: string, id: string) => apply(sub(base, from, to)).tasks.get(id)!.due;
    const rule = '(due: every friday at 3pm | next: 2027-01-01T15:00)';

    it('understands phrases and ISO dates', () => {
      expect(diff(sub(base, '(due: 2026-12-26)', '(due: tomorrow)')).commands).toEqual([]);
      expect(dueAfter('(due: 2026-12-26)', '(due: 2027-02-03)', 'd')).toMatchObject({ date: '2027-02-03', recurring: false });
      expect(dueAfter('(due: 2026-12-26)', '(due: 2027-02-03T18:30)', 'd')).toMatchObject({ date: '2027-02-03T18:30', recurring: false });
      expect(dueAfter('(due: 2026-12-26)', '(due: every monday)', 'd')).toMatchObject({ date: '2026-12-28', recurring: true });
    });
    it('moves only the next occurrence when only next changes', () => {
      expect(dueAfter('next: 2027-01-01T15:00', 'next: 2027-01-08', 'c')).toEqual({ ...friday, date: '2027-01-08T15:00' });
    });
    it('recomputes a stale next when the rule changes', () => {
      expect(dueAfter('every friday at 3pm', 'every monday at 3pm', 'c')).toMatchObject({ date: '2026-12-28T15:00', recurring: true });
    });
    it('keeps the date when only next is left out', () => {
      expect(diff(sub(base, rule, '(due: every friday at 3pm)'))).toEqual({ commands: [], errors: [] });
    });
    it('reports phrases it cannot read, with the lines below', () => {
      const edited = sub(sub(base, '(due: 2026-12-26)', '(due: blorp)'), LINE.e, `${LINE.e}- [ ] N (due: blorp)\n  - [ ] M\n`);
      const { commands, errors } = diff(edited);
      expect(commands).toEqual([]);
      expect(errors.map((e) => e.line)).toEqual([lineOf(edited, 't:d'), lineOf(edited, '] N'), lineOf(edited, '] M')]);
    });
  });

  it('merges alerts and keeps the ids of those that stay', () => {
    const inApp = run(state, [{ type: 'task.update', id: 'c', fields: { alerts: [
      { id: 'al1', type: 'relative', minutesBefore: 30 }, { id: 'al2', type: 'relative', minutesBefore: 5 }] } }]);
    const s = apply(sub(base, '(alert: 30m)', '(alert: 30m) (alert: 1d)'), inApp);
    expect(s.tasks.get('c')!.alerts).toEqual([
      { id: 'al1', type: 'relative', minutesBefore: 30 }, { id: 'al2', type: 'relative', minutesBefore: 5 },
      { id: expect.any(String), type: 'relative', minutesBefore: 1440 },
    ]);
  });

  describe('deleting', () => {
    it('never happens when another line has an error', () => {
      const { commands, errors } = diff(sub(sub(base, LINE.a, ''), 'Epsilon', 'Epsilon (p7)'));
      expect(commands).toEqual([]);
      expect(errors.map((e) => e.message)).toEqual([expect.stringMatching(/not deleted.*"Alpha"/), expect.stringMatching(/p1 to p4/)]);
    });
    it('never happens without front matter or for an empty file', () => {
      for (const edited of [base.slice(base.indexOf('- [ ] Beta')), '', '\n']) {
        const { commands, errors } = diff(edited);
        expect(commands).toEqual([]);
        expect(errors.length).toBeGreaterThan(1);
      }
    });
    it('never happens, and nothing is shortened, when the file stops before a line break', () => {
      const s = run(sample(), [{ type: 'task.update', id: 'e', fields: { description: 'one\ntwo\n\nthree' } }]);
      const text = renderProject(s, 'p');
      for (let end = 0; end < text.length - 1; end++) {
        if (text[end - 1] === '\n') continue;
        const { commands, errors } = diffProject(text, text.slice(0, end), s, now);
        // Only the final id comment may be missing: then the file is complete.
        if (end < text.indexOf('t:e -->')) expect(errors.length, `cut at ${end}`).toBeGreaterThan(0);
        expect(commands, `cut at ${end}`).toEqual([]);
      }
    });
    it('and other edits work in a complete file without a final line break', () => {
      expect(diff(sub(base, LINE.a, '').trimEnd())).toEqual({ commands: [{ type: 'task.delete', id: 'a' }], errors: [] });
      expect(diff(`${base}- [ ] New`).commands).toMatchObject([{ type: 'task.add', title: 'New' }]);
      expect(diff(`${base}- [ ] Gam`).commands).toMatchObject([{ type: 'task.add', title: 'Gam' }]);
      expect(diff(base.replace(/ <!--.*-->/g, '').trimEnd())).toEqual({ commands: [], errors: [] });
      const cut = sub(base, `\n${LINE.e}`, '').trimEnd();
      expect(diff(cut)).toMatchObject({ commands: [], errors: [{ message: expect.stringMatching(/cut off.*"Epsilon"/) }] });
      expect(diff(`${cut}\n`)).toEqual({ commands: [{ type: 'task.delete', id: 'e' }], errors: [] });
    });
    it('still applies the good lines of a file with an error', () => {
      expect(diff(sub(sub(base, 'Alpha', 'Alpha 2'), 'Epsilon', 'Epsilon (p7)')).commands)
        .toEqual([{ type: 'task.update', id: 'a', fields: { title: 'Alpha 2' } }]);
    });

    const many = run(state, Array.from({ length: 12 }, (_, i): Command => ({ type: 'task.add', id: `m${i}`, projectId: 'q', title: `M${i}` })));
    const text = renderProject(many, 'q'); // 13 tasks
    const without = (n: number) => text.split('\n').filter((l) => !Array.from({ length: n }, (_, i) => `t:m${i} `).some((x) => l.includes(x))).join('\n');
    it('of many tasks needs confirmation', () => {
      expect(diffProject(text, without(5), many, now).commands).toHaveLength(5);
      const edited = without(6).replace('Zeta', 'Zeta 2');
      expect(diffProject(text, edited, many, now)).toMatchObject({ commands: [], errors: [{ line: 1, needsConfirmation: true }] });
      expect(diffProject(text, edited, many, now, { allowBulkDelete: true }).commands).toHaveLength(7);
    });
    it('of a small share needs none', () => {
      const big = run(many, Array.from({ length: 20 }, (_, i): Command => ({ type: 'task.add', id: `k${i}`, projectId: 'q', title: `K${i}` })));
      const t = renderProject(big, 'q');
      const edited = t.split('\n').filter((l) => !/t:m[0-5] /.test(l)).join('\n');
      expect(diffProject(t, edited, big, now).commands).toHaveLength(6);
    });
  });

  describe('when the app changed something meanwhile', () => {
    const during = (commands: Command[], edited: string) => diff(edited, run(state, commands));

    it('does not revert it', () => {
      const app: Command[] = [
        { type: 'task.update', id: 'a', fields: { title: 'App', priority: 3 } }, { type: 'task.move', id: 'd', sectionId: 's2' },
        { type: 'task.add', projectId: 'p', title: 'From app' }, { type: 'task.delete', id: 'e' }, { type: 'task.complete', id: 'b1' },
        { type: 'section.update', id: 's1', fields: { name: 'App' } }, { type: 'section.move', id: 's2', position: 'top' },
        { type: 'project.update', id: 'p', fields: { name: 'App' } },
      ];
      expect(during(app, base)).toEqual({ commands: [], errors: [] });
      expect(during(app, sub(base, '(deadline: 2026-12-31)', '(deadline: 2027-01-31)')).commands)
        .toEqual([{ type: 'task.update', id: 'a', fields: { deadline: '2027-01-31' } }]);
    });
    it('keeps a removed task that was edited, and one that got a subtask', () => {
      const edited = sub(sub(base, LINE.a, ''), LINE.e, '');
      const { commands, errors } = during([
        { type: 'task.update', id: 'a', fields: { title: 'App' } }, { type: 'task.add', id: 'e1', parentId: 'e', title: 'sub' },
      ], edited);
      expect(commands).toEqual([]);
      expect(errors).toHaveLength(2);
    });
    it('keeps a removed section that got a task', () => {
      const edited = base.slice(0, base.indexOf('## Later'));
      const { commands, errors } = during([{ type: 'task.add', sectionId: 's2', title: 'new' }], edited);
      expect(commands).toEqual([{ type: 'task.delete', id: 'e' }]);
      expect(errors).toHaveLength(1);
    });
    it('reports edits of a deleted task and ignores removing it', () => {
      const app: Command[] = [{ type: 'task.delete', id: 'e' }];
      expect(during(app, sub(base, 'Epsilon', 'E2'))).toMatchObject({ commands: [], errors: [{ line: lineOf(base, 't:e') }] });
      expect(during(app, sub(base, LINE.e, ''))).toEqual({ commands: [], errors: [] });
    });
    it('does not complete a repeating task twice', () => {
      const edited = sub(base, '- [ ] Gamma', '- [x] Gamma');
      expect(diff(edited).commands).toEqual([{ type: 'task.complete', id: 'c' }]);
      expect(during([{ type: 'task.complete', id: 'c' }], edited)).toMatchObject({ commands: [], errors: [{ line: lineOf(base, 't:c') }] });
    });
    it('still adds a task whose section is gone', () => {
      const { commands } = during([{ type: 'section.delete', id: 's2' }], `${base}- [ ] New\n`);
      expect(commands).toMatchObject([{ type: 'task.add', title: 'New', projectId: 'p', sectionId: null }]);
    });
  });
});

describe('blank names', () => {
  const clock = '999999999999999-00000-z';
  const old = applyPatches(state, [
    { type: 'project', id: 'p', fields: { name: '' }, clock }, { type: 'section', id: 's1', fields: { name: ' ' }, clock },
  ]);
  const text = renderProject(old, 'p');

  it('from older data do not stand in the way of other edits', () => {
    expect(diffProject(text, text, old, now)).toEqual({ commands: [], errors: [] });
    const edited = sub(sub(text, LINE.a, ''), 'Epsilon', 'E2');
    expect(diffProject(text, edited, old, now)).toEqual({
      commands: [{ type: 'task.update', id: 'e', fields: { title: 'E2' } }, { type: 'task.delete', id: 'a' }], errors: [],
    });
    expect(diffProject('', text, old, now)).toEqual({ commands: [], errors: [] });
  });

  it('can be replaced in the file', () => {
    const { commands, errors } = diffProject(text, sub(sub(text, 'name: ""', 'name: Home'), '## &#32;', '## Shop'), old, now);
    expect(errors).toEqual([]);
    const s = run(old, commands);
    expect([s.projects.get('p')!.name, s.sections.get('s1')!.name]).toEqual(['Home', 'Shop']);
  });

  it.each(['""', '', '" "', '"\\u200b"'])('cannot be given to a project: %s', (name) => {
    const edited = sub(base.replace(/^name: .*$/m, () => `name: ${name}`), 'Epsilon', 'E2');
    expect(diff(edited)).toMatchObject({
      commands: [{ type: 'task.update', id: 'e', fields: { title: 'E2' } }], errors: [{ line: 3, message: expect.stringMatching(/needs a name/) }],
    });
  });

  it('cannot be given to a section', () => {
    const renamed = sub(base, '## Shop', '## \u200b');
    expect(diff(renamed)).toMatchObject({ commands: [], errors: [{ line: lineOf(base, '## Shop') }] });
    const added = `${base}\n## \u200b\n\n- [ ] New\n`;
    expect(diff(added)).toMatchObject({ commands: [], errors: [{ line: lineOf(added, '## \u200b') }, { line: lineOf(added, '] New') }] });
    const copied = `${text}\n## &#32; <!-- s:s1 -->\n\n- [ ] New\n`;
    expect(diffProject(text, copied, old, now)).toMatchObject({ commands: [], errors: [{}, {}] });
  });
});

describe('planFolder', () => {
  const other = renderProject(state, 'q');
  const plan = (p: string | null, q: string | null, s = state, options: PlanOptions = {}) =>
    planFolder([{ file: 'p.md', base, edited: p }, { file: 'q.md', base: other, edited: q }], s, now, { newId: counter('n'), ...options });

  it('moves a task cut from one file and pasted into another, either way round', () => {
    const cut = sub(base, LINE.d, '');
    const pasted = other + LINE.d;
    const move = { type: 'task.move', id: 'd', projectId: 'q', sectionId: null, parentId: null, position: { after: 'z' } };
    expect(plan(cut, pasted)).toEqual({ commands: [move], errors: [] });
    expect(planFolder([{ file: 'q.md', base: other, edited: pasted }, { file: 'p.md', base, edited: cut }], state, now))
      .toEqual({ commands: [move], errors: [] });
  });

  it('moves a whole section, and applies edits made on the way', () => {
    const at = base.indexOf('## Later');
    const { commands, errors } = plan(base.slice(0, at), `${other}\n${base.slice(at).replace('Epsilon', 'E2')}`);
    expect(errors).toEqual([]);
    expect(commands).toEqual([
      { type: 'section.move', id: 's2', projectId: 'q', position: 'bottom' },
      { type: 'task.update', id: 'e', fields: { title: 'E2' } },
    ]);
    expect(run(state, commands).tasks.get('e')!.projectId).toBe('q');
  });

  it('deletes a line removed from a section on its way to another file', () => {
    const at = base.indexOf('## Shop');
    const end = base.indexOf('## Later');
    const { commands, errors } = plan(base.slice(0, at) + base.slice(end), `${other}\n${sub(base.slice(at, end), LINE.d, '')}`);
    expect(errors).toEqual([]);
    const s = run(state, commands);
    expect(s.tasks.get('d')!.deleted).toBe(true);
    expect(s.tasks.get('c')).toMatchObject({ deleted: false, projectId: 'q', sectionId: 's1' });
  });

  it('treats a line present in both files as a copy, also when the other file is unchanged', () => {
    for (const { commands } of [
      plan(base, other + LINE.d), planFolder([{ file: 'q.md', base: other, edited: other + LINE.d }], state, now, { newId: counter('n') }),
    ]) expect(commands).toMatchObject([{ type: 'task.add', title: 'Delta', projectId: 'q' }]);
  });

  it('deletes nothing while the other file has an error', () => {
    const { commands, errors } = plan(sub(base, LINE.d, ''), `${other}- [ ] Delta (p9) <!-- t:d -->\n`);
    expect(commands).toEqual([]);
    expect(errors).toMatchObject([{ file: 'q.md', line: lineOf(other, 't:z') + 1 }]);
    const mislabeled = plan(sub(base, LINE.d, ''), sub(other, 'id: "q"', 'id: "r"') + LINE.d);
    expect(mislabeled.commands).toEqual([]);
    expect(mislabeled.errors.map((e) => e.file)).toEqual(['p.md', 'q.md']);
  });

  it('a file that needs confirmation does not hold up the others', () => {
    const { commands, errors } = plan(base.slice(0, base.indexOf('- [ ] Alpha')), sub(other, 'Zeta', 'Z2'));
    expect(commands).toEqual([{ type: 'task.update', id: 'z', fields: { title: 'Z2' } }]);
    expect(errors).toMatchObject([{ file: 'p.md', needsConfirmation: true }]);
  });

  it('never deletes a project, and ignores a duplicated or unknown file', () => {
    expect(plan(null, other)).toMatchObject({ commands: [], errors: [{ file: 'p.md' }] });
    const copy = planFolder([{ file: 'copy.md', base: '', edited: base }, { file: 'p.md', base, edited: base }], state, now);
    expect(copy).toMatchObject({ commands: [], errors: [{ file: 'copy.md' }] });
    expect(diffProject('', sub(base, 'id: "p"', 'id: "nope"'), state, now)).toMatchObject({ commands: [], errors: [{ line: 1 }] });
  });

  it('names the files whose base is used up', () => {
    const broken = sub(base, 'Alpha (p1)', 'Alpha (p9)');
    expect(plan(`${broken}- [x] Done\n`, sub(other, 'Zeta', 'Z2')).rebaseFiles).toEqual(['p.md']);
    expect(plan(broken, other).rebaseFiles).toBeUndefined();
    expect(plan(sub(base, 'Epsilon', 'E2'), other).rebaseFiles).toBeUndefined();
    // Nothing in a file waiting for confirmation was applied.
    expect(plan(base.slice(0, base.indexOf('- [ ] Alpha')), sub(other, 'Zeta', 'Z2')).rebaseFiles).toBeUndefined();
  });

  it('without a base it applies edits but deletes nothing', () => {
    expect(diffProject('', sub(sub(base, LINE.a, ''), 'Epsilon', 'E2'), state, now).commands)
      .toEqual([{ type: 'task.update', id: 'e', fields: { title: 'E2' } }]);
  });
});

// ---------- Properties ----------

const nasty = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 12 }),
  fc.array(fc.constantFrom(
    '(p1)', '(p7)', '(P2)', '(reminder)', '(due: ', '(due :', '(deadline:', '(alert: 5m)', ')', '|', ' | next: ', '<!--', '-->', '<!-- t:a -->',
    '<!-- s:a -->', '\\', '\\\\', '&#10;', '&#', '32;', '&', ' ', '  ', '\t', '\n', '\r', '\r\n', '\u2028', '\u0085', '\u00a0', '\ufeff', '\ud800',
    '- [ ] ', '> ', '## ', '---', 'a', 'é', '😀', '*b*', '"',
  ), { maxLength: 8 }).map((p) => p.join('')),
);
const priority = fc.constantFrom<Priority>(1, 2, 3, 4);
const due = fc.oneof(
  fc.constant(null),
  fc.constantFrom<Due>(friday, { date: '2026-12-26', string: 'tomorrow', recurring: false },
    { date: '2026-12-30T08:00', string: 'dec 30 8am', recurring: false }),
  nasty.filter((s) => s.trim() !== '' && !/^\s*\d{4}-/.test(s)).map((string): Due => ({ date: '2027-01-02', string, recurring: true })),
);
const alerts = fc.array(fc.oneof(
  fc.nat({ max: 5000 }).map((minutesBefore): Omit<Alert, 'id'> => ({ type: 'relative', minutesBefore } as Alert)),
  fc.nat({ max: 5000 }).map((minutesBefore): Omit<Alert, 'id'> => ({ type: 'deadline', minutesBefore } as Alert)),
  fc.constant({ type: 'absolute', at: '2026-12-31T09:00' } as Alert),
), { maxLength: 3 }).map((list) => list.map((a, i) => ({ ...a, id: `al${i}` }) as Alert));

const taskSeed = fc.record({
  title: nasty, description: nasty, priority, due, deadline: fc.constantFrom(null, '2026-12-31', '2026-12-31T15:00'), alerts, reminder: fc.boolean(),
  place: fc.nat(), section: fc.constantFrom(null, 's0', 's1'),
});
const seeds = fc.record({ name: nasty, sections: fc.tuple(nasty, nasty), tasks: fc.array(taskSeed, { maxLength: 12 }) });

function build(seed: typeof seeds extends fc.Arbitrary<infer S> ? S : never): State {
  const adds = seed.tasks.map(({ place, section, ...t }, i): Command => {
    const parent = place % (i + 2); // one in several is a subtask of an earlier task
    return { type: 'task.add', id: `t${i}`, projectId: 'p', ...t, ...(parent < i ? { parentId: `t${parent}` } : { sectionId: section }) };
  });
  const s = run(emptyState(), [
    { type: 'project.add', id: 'p', name: 'Name' },
    ...seed.sections.map((_, i): Command => ({ type: 'section.add', id: `s${i}`, projectId: 'p', name: 'Name' })),
    ...adds,
  ]);
  // Not by command, which refuses blank names: older data can have them.
  const clock = '000000999999999-00000-old';
  return applyPatches(s, [
    { type: 'project', id: 'p', fields: { name: seed.name }, clock },
    ...seed.sections.map((name, i): Patch => ({ type: 'section', id: `s${i}`, fields: { name }, clock })),
  ]);
}

const alertFact = (a: DocAlert) => (a.type === 'absolute' ? a.at : `${a.type} ${a.minutesBefore}`);

/** What the file promises to preserve about a task. */
const facts = (t: Task) => ({
  id: t.id, title: t.title, description: t.description, priority: t.priority, deadline: t.deadline, reminder: t.reminder,
  due: t.due && (t.due.recurring ? { text: t.due.string, next: t.due.date } : { text: t.due.date, next: null }),
  alerts: t.alerts.map(alertFact).sort(),
  parent: t.parentId, section: t.sectionId,
});

// fc.assert returns a promise; without returning it, a failing property would not fail its test.
describe('properties', () => {
  it('render then parse gives back the same tasks', () => {
    return fc.assert(fc.property(seeds, fc.boolean(), (seed, crlf) => {
      const s = build(seed);
      const text = renderProject(s, 'p');
      const { doc, errors } = parseProject(crlf ? text.replaceAll('\n', '\r\n') : text);
      expect(errors).toEqual([]);
      expect(doc.name).toBe(s.projects.get('p')!.name);
      expect(doc.sections.map((x) => [x.id, x.name])).toEqual(seed.sections.map((name, i) => [`s${i}`, name]));
      const parsed = doc.tasks.map((t) => ({
        id: t.id, title: t.title, description: t.description, priority: t.priority, deadline: t.deadline, reminder: t.reminder, due: t.due,
        alerts: t.alerts.map(alertFact).sort(),
        parent: t.parent === null ? null : doc.tasks[t.parent]!.id, section: t.section === null ? null : doc.sections[t.section]!.id,
      }));
      const byId = (a: { id: string | null }, b: { id: string | null }) => (a.id! < b.id! ? -1 : 1);
      expect(parsed.sort(byId)).toEqual([...s.tasks.values()].map(facts).sort(byId));
    }), { numRuns: 400 });
  });

  it('diff of a file with itself is empty', () => {
    return fc.assert(fc.property(seeds, (seed) => {
      const s = build(seed);
      const text = renderProject(s, 'p');
      expect(diffProject(text, text, s, now)).toEqual({ commands: [], errors: [] });
    }), { numRuns: 200 });
  });

  const id = fc.nat({ max: 11 }).map((n) => `t${n}`);
  const change: fc.Arbitrary<Command> = fc.oneof(
    { weight: 4, arbitrary: fc.record({
      type: fc.constant('task.move' as const), id,
      target: fc.oneof(id.map((parentId) => ({ parentId })), fc.constantFrom({ sectionId: 's0' }, { sectionId: 's1' }, { projectId: 'p' })),
      position: fc.oneof(fc.constantFrom('top' as const, 'bottom' as const), id.map((after) => ({ after }))),
    }).map(({ target, ...c }): Command => ({ ...c, ...target })) },
    fc.record({ type: fc.constant('task.update' as const), id, fields: fc.record(
      { title: nasty.filter((s) => s !== ''), description: nasty, priority, due, alerts }, { requiredKeys: [] }) }),
    fc.record({ type: fc.constant('task.setReminder' as const), id, reminder: fc.boolean() }),
    fc.record({ type: fc.constant('task.delete' as const), id }),
    fc.record({ type: fc.constant('task.add' as const), id: fc.nat({ max: 3 }).map((n) => `new${n}`), parentId: id, projectId: fc.constant('p'), title: fc.constant('new') }),
    fc.record({ type: fc.constant('section.move' as const), id: fc.constant('s1'), position: fc.constantFrom('top' as const, 'bottom' as const) }),
  );
  /** New lines are written without an id; the ids they get differ, so compare without them. */
  const anonymous = (text: string) => text.replace(/ <!-- t:(?:new|n)\d+ -->/g, '');

  it('applying the diff between two versions produces the second version', () => {
    return fc.assert(fc.property(seeds, fc.array(change, { maxLength: 6 }), (seed, changes) => {
      const before = build(seed);
      const after = run(before, changes, makeCtx('y'));
      const target = renderProject(after, 'p');
      const { commands, errors } = diffProject(
        renderProject(before, 'p'), anonymous(target), before, now, { newId: counter('n'), allowBulkDelete: true });
      // A made-up rule cannot be read back as a new rule; those runs prove nothing here.
      fc.pre(!errors.some((e) => /not a date I understand|repeating rule/.test(e.message)));
      expect(errors).toEqual([]);
      expect(anonymous(renderProject(run(before, commands), 'p'))).toBe(anonymous(target));
    }), { numRuns: 400 });
  });

  it('dropping every id comment changes nothing', () => {
    return fc.assert(fc.property(seeds, (seed) => {
      const s = build(seed);
      fc.pre([...s.tasks.values()].every((t) => t.title !== '') && seed.sections.every((name) => !isBlankName(name)));
      const text = renderProject(s, 'p');
      const bare = text.split('\n').map((l) => (/^ *>/.test(l) ? l : l.replace(/ <!-- [ts]:[^ ]+ -->$/, ''))).join('\n');
      expect(diffProject(text, bare, s, now)).toEqual({ commands: [], errors: [] });
    }), { numRuns: 200 });
  });

  it('changes made in the app only are never reverted', () => {
    return fc.assert(fc.property(seeds, fc.array(change, { maxLength: 6 }), (seed, changes) => {
      const before = build(seed);
      const text = renderProject(before, 'p');
      expect(diffProject(text, text, run(before, changes, makeCtx('y')), now)).toEqual({ commands: [], errors: [] });
    }), { numRuns: 200 });
  });

  it('survives any text without throwing', () => {
    return fc.assert(fc.property(seeds, fc.array(fc.tuple(fc.nat(), fc.nat({ max: 40 }), nasty), { maxLength: 4 }), (seed, cuts) => {
      const s = build(seed);
      const text = renderProject(s, 'p');
      let edited = text;
      for (const [at, length, insert] of cuts) {
        const i = at % (edited.length + 1);
        edited = edited.slice(0, i) + insert + edited.slice(i + length);
      }
      const { errors, commands } = diffProject(text, edited, s, now);
      if (parseProject(edited).errors.length) expect(errors.length).toBeGreaterThan(0);
      if (parseProject(edited).errors.length) expect(commands.filter((c) => c.type.endsWith('.delete'))).toEqual([]);
    }), { numRuns: 300 });
  });
});
