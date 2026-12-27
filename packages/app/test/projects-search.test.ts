import { describe, expect, test } from 'vitest';
import { ClockSource, emptyState, execute } from '@todoer/core';
import type { Command, State } from '@todoer/core';
import { commandMatches, findProjects, findSections, findTasks, matchingLine } from '../src/screens/search-results.ts';
import { archivedRows, dropCommand, projectContents, projectRows, stepCommand } from '../src/shell/project-tree.ts';

const clock = new ClockSource('test', () => 1);
let ids = 0;
const run = (state: State, ...commands: Command[]): State => commands.reduce((s, c) => execute(s, c, {
  now: { date: '2026-03-11', time: '10:00' }, nowIso: `2026-03-11T10:00:${String(++ids % 60).padStart(2, '0')}Z`, clock, newId: () => `n${++ids}`,
}).state, state);
const add = (id: string, parentId: string | null = null, name = id): Command => ({ type: 'project.add', id, name, parentId });
const inbox: Command = { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true };
const outline = (rows: ReturnType<typeof projectRows>): string => rows.map((r) => '-'.repeat(r.depth) + r.project.id).join(' ');

describe('project tree', () => {
  const base = run(emptyState(), inbox, add('a'), add('a1', 'a'), add('a2', 'a'), add('b'), add('c'));

  test('dropping below an unfolded parent goes to its top, below a folded one beside it', () => {
    const drop = (folded: Set<string>): string => outline(projectRows(run(base, dropCommand(projectRows(base, folded), 'c', 'a', 'after')!)));
    expect(drop(new Set())).toBe('a -c -a1 -a2 b');
    expect(drop(new Set(['a']))).toBe('a -a1 -a2 c b');
  });

  // Other devices can produce this: one archives the parent while another adds or restores a child.
  const orphaned = (): State => {
    const s = run(base, { type: 'project.archive', id: 'a' });
    const projects = new Map(s.projects);
    for (const id of ['a1', 'a2']) projects.set(id, { ...projects.get(id)!, archivedAt: null });
    return { ...s, projects };
  };

  test('children of an archived or missing parent show at the top level and can be ordered there', () => {
    const s = orphaned();
    const shown = outline(projectRows(s)).split(' ');
    expect([...shown].sort()).toEqual(['a1', 'a2', 'b', 'c']);
    for (const over of shown) {
      for (const id of shown.filter((x) => x !== over)) {
        for (const zone of ['before', 'after'] as const) {
          const rest = shown.filter((x) => x !== id);
          rest.splice(rest.indexOf(over) + (zone === 'after' ? 1 : 0), 0, id);
          expect(outline(projectRows(run(s, dropCommand(projectRows(s), id, over, zone)!)))).toBe(rest.join(' '));
        }
      }
    }
    expect(outline(projectRows(run(s, stepCommand(projectRows(s), shown[1]!, -1)!)))).toBe([shown[1], shown[0], shown[2], shown[3]].join(' '));

    const projects = new Map(base.projects);
    projects.set('lost', { ...projects.get('b')!, id: 'lost', parentId: 'nowhere' });
    expect(projectRows({ ...base, projects }).find((r) => r.project.id === 'lost')?.depth).toBe(0);
  });

  test('archived projects keep their nesting in the list', () => {
    expect(outline(archivedRows(run(base, { type: 'project.archive', id: 'a' }, { type: 'project.archive', id: 'c' })))).toBe('a -a1 -a2 c');
    expect(outline(archivedRows(orphaned()))).toBe('a');
  });

  test('counts exactly what deleting removes', () => {
    const s = run(
      base, { type: 'section.add', id: 's', projectId: 'a1', name: 's' }, { type: 'task.add', id: 't1', title: 't1', projectId: 'a' },
      { type: 'task.add', id: 't2', title: 't2', sectionId: 's' }, { type: 'task.add', id: 't3', title: 't3', parentId: 't2' },
      { type: 'task.add', id: 't4', title: 't4', projectId: 'b' }, { type: 'task.add', id: 't5', title: 't5', projectId: 'a' },
      { type: 'task.complete', id: 't3' }, { type: 'task.delete', id: 't5' }, { type: 'project.archive', id: 'a2' },
    );
    expect(projectContents(s, 'a')).toEqual({ subprojects: 2, tasks: 3, completed: 1 });
    const alive = (state: State): number => [...state.tasks.values()].filter((t) => !t.deleted).length;
    expect(alive(s) - alive(run(s, { type: 'project.delete', id: 'a' }))).toBe(3);
  });
});

describe('search', () => {
  const s = run(
    emptyState(), inbox, add('cafe', null, 'Café plans'), add('old', null, 'Old plans'), add('plan', null, 'Plan B'),
    { type: 'section.add', id: 's1', projectId: 'cafe', name: 'Menu' }, { type: 'section.add', id: 's2', projectId: 'old', name: 'Menu' },
    { type: 'task.add', id: 't1', title: 'Order menus', description: 'first line\nask the Printer', projectId: 'cafe' },
    { type: 'task.add', id: 't2', title: 'Old menu', projectId: 'cafe' },
    { type: 'task.complete', id: 't2' }, { type: 'project.archive', id: 'old' },
  );
  test('projects: accents, order, archived ones last', () => {
    expect(findProjects(s, 'CAFE').map((p) => p.id)).toEqual(['cafe']);
    expect(findProjects(s, 'plan').map((p) => p.id)).toEqual(['plan', 'cafe', 'old']);
    expect(findProjects(s, '').map((p) => p.id)).toEqual(['inbox', 'cafe', 'plan', 'old']);
  });
  test('sections of archived projects are left out', () => {
    expect(findSections(s, 'menu').map((x) => x.section.id)).toEqual(['s1']);
    expect(findSections(s, ' ')).toEqual([]);
  });
  test('tasks: open and completed apart, and why one was found', () => {
    const { open, completed } = findTasks(s, 'menu');
    expect([open.map((t) => t.id), completed.map((t) => t.id)]).toEqual([['t1'], ['t2']]);
    expect(matchingLine(s, s.tasks.get('t1')!, 'menu printer')).toBe('ask the Printer');
    expect(matchingLine(s, s.tasks.get('t1')!, 'order')).toBeNull();
  });
  test('commands match from the start of words', () => {
    expect(commandMatches('go to home', 'go ho')).toBe(true);
    expect(commandMatches('go to home', 'ome')).toBe(false);
    expect(commandMatches('go to home', '')).toBe(false);
  });
});
