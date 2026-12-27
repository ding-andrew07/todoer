import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { applyPatches, ClockSource, emptyState, execute, parseProject, renderProject } from '@todoer/core';
import type { Command } from '@todoer/core';
import { writeAtomic } from '../src/atomic.ts';
import { fitsName, freeName, nameKey, safeName } from '../src/file-names.ts';
import { projectRenderer } from '../src/markdown-folder.ts';
import { rebase, withoutRemoved } from '../src/rebase.ts';
import { addRev, revOf, splitRev } from '../src/rev.ts';
import { Versions } from '../src/versions.ts';
import { NOW, tempFolder } from './helpers.ts';

describe('file names', () => {
  test.each([
    ['Home', 'Home'], ['CON', '_CON'], ['con.txt', '_con.txt'], ['Com1', '_Com1'], ['COM¹', '_COM¹'], ['Console', 'Console'],
    ['AUX .x', '_AUX .x'], ['a/b\\c:d', 'a-b-c-d'], ['What?', 'What-'], ['trailing. . ', 'trailing'], ['..hidden', 'hidden'],
    ['', 'Project'], ['???', 'Project'], ['  ', 'Project'], ['Café ☕', 'Café ☕'], ['a\u0000b\nc', 'a-b-c'], ['a\u202Eb', 'a-b'], ['a\u{10FFFF}b', 'a-b'],
  ])('%j becomes %j', (from, to) => expect(safeName(from)).toBe(to));

  test('any name can be written, and is short enough', async () => {
    const dir = tempFolder();
    await fc.assert(fc.property(fc.string({ unit: 'binary', maxLength: 300 }), (name) => {
      const file = freeName(safeName(name), () => true);
      expect(Buffer.byteLength(file)).toBeLessThan(200);
      writeFileSync(join(dir, file), 'x');
      // Not renamed by the system, and not a device or a stream of another file.
      expect(readdirSync(dir)).toContain(file);
    }), { numRuns: 300 });
  });

  test('numbers names that are taken, ignoring case', () => {
    const taken = new Set(['HOME.MD', 'HOME (2).MD']);
    expect(freeName('home', (key) => !taken.has(key))).toBe('home (3).md');
    expect(nameKey('é.md')).toBe(nameKey('E\u0301.MD'));
    expect(fitsName('Home (2).md', 'Home')).toBe(true);
    expect(fitsName('Homes.md', 'Home')).toBe(false);
  });
});

describe('rev', () => {
  const rendered = '---\nid: "a"\nname: "A"\n---\n\n- [ ] One <!-- t:1 -->\n';

  test('goes into the front matter and comes out again with the same line numbers', () => {
    const file = addRev(rendered);
    expect(file.split('\n')[3]).toBe(`rev: ${revOf(rendered)}`);
    const split = splitRev(file);
    expect(split).toMatchObject({ rev: revOf(rendered), untouched: true });
    expect(split.text.split('\n')).toHaveLength(file.split('\n').length);
    expect(parseProject(split.text).errors).toEqual([]);
  });

  test('accepts a byte order mark, Windows line breaks and quotes', () => {
    const file = `\uFEFF${addRev(rendered).replace(/\n/g, '\r\n')}`;
    expect(splitRev(file)).toMatchObject({ rev: revOf(rendered), untouched: true });
    expect(splitRev(addRev(rendered).replace(/rev: (.*)/, 'rev: "$1"')).rev).toBe(revOf(rendered));
  });

  test('notices edits', () => {
    expect(splitRev(addRev(rendered).replace('One', 'Two'))).toMatchObject({ rev: revOf(rendered), untouched: false });
    expect(splitRev(rendered)).toMatchObject({ rev: null, untouched: false, text: rendered });
    expect(splitRev(addRev(rendered).replace(/rev: .*/, 'rev: nonsense')).rev).toBeNull();
    // Not front matter: a title that looks like it.
    expect(splitRev(`${rendered}rev: ${revOf(rendered)}\n`).rev).toBeNull();
  });
});

test('an atomic write leaves nothing behind when it is called off or fails', () => {
  const dir = tempFolder();
  const file = join(dir, 'a.md');
  expect(writeAtomic(file, 'one')).toBe(true);
  expect(writeAtomic(file, 'two', () => false)).toBe(false);
  expect(readFileSync(file, 'utf8')).toBe('one');
  mkdirSync(join(dir, 'b.md'));
  expect(() => writeAtomic(join(dir, 'b.md'), 'x')).toThrow();
  expect(readdirSync(dir).sort()).toEqual(['a.md', 'b.md']);
});

test('versions keep the last 50 texts and notice damaged ones', async () => {
  const dir = tempFolder();
  const versions = new Versions(dir);
  const texts = Array.from({ length: 53 }, (_, i) => `text ${i}`);
  for (const text of texts) {
    versions.save('p', text);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(versions.read('p', revOf(texts[2]!))).toBeNull();
  expect(versions.read('p', revOf(texts[3]!))).toBe('text 3');
  expect(versions.read('P', revOf(texts[3]!))).toBeNull();
  // Back to an old text: it counts as new again.
  versions.save('p', texts[3]!);
  versions.save('p', 'one more');
  expect(versions.read('p', revOf(texts[3]!))).toBe('text 3');
  expect(versions.read('p', revOf(texts[4]!))).toBeNull();
  const file = readdirSync(join(dir, readdirSync(dir)[0]!)).find((f) => f.startsWith(revOf('one more')))!;
  writeFileSync(join(dir, readdirSync(dir)[0]!, file), 'damaged');
  expect(versions.read('p', revOf('one more'))).toBeNull();
});

// Random projects, to check texts against each other.
const word = fc.constantFrom('milk', 'a (due: x)', 'b <!-- t:1 -->', '**bold**', 'a\nb', '\\(p1)', ' x ');
const step = fc.oneof(
  fc.record({ kind: fc.constant('add' as const), title: word, note: fc.constantFrom('', 'one\ntwo', '> x'), under: fc.nat(20), done: fc.boolean(), due: fc.nat(3) }),
  fc.record({ kind: fc.constant('section' as const), title: word }),
  fc.record({ kind: fc.constant('delete' as const), under: fc.nat(20) }),
);

function build(steps: readonly (typeof step extends fc.Arbitrary<infer T> ? T : never)[]) {
  let state = emptyState();
  let n = 0;
  const ctx = { now: NOW, nowIso: '2026-03-11T10:00:00Z', clock: new ClockSource('t', () => 1), newId: () => `n${++n}` };
  const run = (command: Command) => void (state = execute(state, command, ctx).state);
  for (const id of ['p', 'q']) run({ type: 'project.add', id, name: `Project ${id}` });
  const ids: string[] = [];
  const sections: string[] = [];
  const dues = [null, { date: '2026-03-12', string: 'tomorrow', recurring: false }, { date: '2026-03-12T09:00', string: 'every day at 9am', recurring: true }, null];
  for (const s of steps) {
    if (s.kind === 'section') {
      sections.push(`s${++n}`);
      run({ type: 'section.add', id: sections.at(-1)!, projectId: n % 2 ? 'p' : 'q', name: s.title });
    } else if (s.kind === 'delete') run({ type: 'task.delete', id: ids[s.under] ?? '' });
    else {
      const id = `t${++n}`;
      const parentId = ids[s.under];
      const sectionId = sections[s.under];
      run({
        type: 'task.add', id, title: s.title, description: s.note, due: dues[s.due]!, projectId: n % 2 ? 'p' : 'q', priority: ((n % 4) + 1) as 1,
        ...(sectionId && { sectionId }), ...(parentId && { parentId }), alerts: [{ id: 'a', type: 'relative', minutesBefore: 30 }],
      });
      ids.push(id);
      if (s.done) run({ type: 'task.complete', id });
    }
  }
  return state;
}

test('rendering all projects at once gives the same text as one by one', async () => {
  await fc.assert(fc.property(fc.array(step, { maxLength: 25 }), (steps) => {
    const state = build(steps);
    const render = projectRenderer(state);
    for (const id of ['p', 'q']) expect(render(id)).toBe(renderProject(state, id));
  }), { numRuns: 300 });
});

test('without changes the new base is the old one', async () => {
  await fc.assert(fc.property(fc.array(step, { maxLength: 25 }), (steps) => {
    const base = renderProject(build(steps), 'p');
    expect(rebase([{ projectId: 'p', base, edited: base, errors: [] }], []).get('p')!.base).toBe(base);
    expect(withoutRemoved(base, base)).toBe(base);
  }), { numRuns: 300 });
});

test('applyPatches is given a state of its own', () => {
  // Guards the helper above: core states are immutable.
  const state = build([]);
  applyPatches(state, []);
  expect(state.projects.size).toBe(2);
});
