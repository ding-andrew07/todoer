import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import * as fc from 'fast-check';
import { applyPatches, emptyState, execute, ClockSource } from '@todoer/core';
import type { Command, State } from '@todoer/core';
import { parseInline, plainText, safeHref } from '../src/ui/markdown-inline.ts';
import type { Inline } from '../src/ui/markdown-inline.ts';
import { place } from '../src/ui/position.ts';
import { PROJECT_COLORS, PROJECT_ICONS } from '../src/ui/project-look.tsx';
import { matchesChord, matchKeys } from '../src/shell/shortcuts.ts';
import type { KeyPress } from '../src/shell/shortcuts.ts';
import { formatKeys, SHORTCUT_IDS, shortcutEntry } from '../src/shell/shortcut-catalog.ts';
import { parseHash, routeHash, taskHash } from '../src/shell/router.ts';
import { dropCommand, projectRows, stepCommand } from '../src/shell/project-tree.ts';

describe('inline Markdown', () => {
  /** Compact form for comparing: tags around text. */
  const show = (nodes: Inline[]): string => nodes.map((n) => {
    if (n.type === 'text') return n.text;
    if (n.type === 'code') return `<code>${n.text}</code>`;
    if (n.type === 'link') return `<a ${n.href}>${show(n.children)}</a>`;
    return `<${n.type}>${show(n.children)}</${n.type}>`;
  }).join('');

  test.each([
    ['plain text', 'plain text'],
    ['**bold** and *italic* and _so is this_', '<strong>bold</strong> and <em>italic</em> and <em>so is this</em>'],
    ['__bold__ ~~gone~~', '<strong>bold</strong> <del>gone</del>'],
    ['**a *b* c**', '<strong>a <em>b</em> c</strong>'],
    ['***both***', '<strong><em>both</em></strong>'],
    ['*a **b***', '<em>a <strong>b</strong></em>'],
    ['`a*b*` ``x`y``', '<code>a*b*</code> <code>x`y</code>'],
    ['2 * 3 * 4 and snake_case_name', '2 * 3 * 4 and snake_case_name'],
    ['**open', '**open'],
    ['\\*not\\* a \\[link](x)', '*not* a [link](x)'],
    ['[site](https://example.com/a_b_c)', '<a https://example.com/a_b_c>site</a>'],
    ['[**b** x](https://example.com "Title")!', '<a https://example.com/><strong>b</strong> x</a>!'],
    ['[wiki](https://example.com/A_(b))', '<a https://example.com/A_(b)>wiki</a>'],
    ['see https://example.com/x?a=1&b=2, ok', 'see <a https://example.com/x?a=1&b=2>https://example.com/x?a=1&b=2</a>, ok'],
    ['(https://example.com/a_(b))', '(<a https://example.com/a_(b)>https://example.com/a_(b)</a>)'],
    ['[mail](mailto:a@example.com)', '<a mailto:a@example.com>mail</a>'],
    ['[x](javascript:alert(1))', '[x](javascript:alert(1))'],
    ['[x](data:text/html,hi) [y](/etc) [z](file:///c:/x)', '[x](data:text/html,hi) [y](/etc) [z](file:///c:/x)'],
    ['<b>hi</b> <img src=x onerror=alert(1)>', '<b>hi</b> <img src=x onerror=alert(1)>'],
    ['https:// alone', 'https:// alone'],
  ])('%s', (text, expected) => {
    expect(show(parseInline(text))).toBe(expected);
  });

  test('links only ever lead to http, https and mailto', async () => {
    const bits = fc.constantFrom('[', ']', '(', ')', '*', '**', '_', '`', '~~', '\\', ' ', 'a', 'é', '\n', '\t', '"', '<', '>',
      'https://e.x/', 'java', 'script:', 'data:', 'mailto:', 'JaVaScRiPt:', '&#106;', 'vbscript:');
    await fc.assert(fc.property(fc.array(bits, { maxLength: 24 }), (parts) => {
      const walk = (nodes: Inline[]): void => {
        for (const n of nodes) {
          if (n.type === 'link') expect(n.href).toMatch(/^(https?|mailto):/);
          if ('children' in n) walk(n.children);
        }
      };
      walk(parseInline(parts.join('')));
    }), { numRuns: 2000 });
  });

  test('text without special characters comes through whole', async () => {
    await fc.assert(fc.property(fc.string({ unit: 'grapheme' }), (text) => {
      fc.pre(!/[\\`[*_~:]/.test(text));
      expect(plainText(text)).toBe(text);
    }));
  });

  test('long hostile text stays fast', () => {
    const start = performance.now();
    for (const bit of ['[', '*a ', '**', '`', '_a', '[a](', '~~a', '\\', '[[a]', 'https://a(']) parseInline(bit.repeat(5000));
    expect(performance.now() - start).toBeLessThan(3000);
  });

  test('refuses addresses hidden behind control characters', () => {
    expect(safeHref('java\nscript:alert(1)')).toBeNull();
    expect(safeHref(' https://example.com')).toBeNull();
  });
});

describe('placing menus', () => {
  const screen = { width: 1000, height: 700 };
  test('opens below, or above when there is no room below', () => {
    const size = { width: 200, height: 300 };
    const how = { side: 'bottom', align: 'start', gap: 4 } as const;
    expect(place({ left: 100, top: 100, width: 50, height: 20 }, size, screen, how)).toMatchObject({ left: 100, top: 124 });
    expect(place({ left: 100, top: 600, width: 50, height: 20 }, size, screen, how)).toMatchObject({ left: 100, top: 296 });
  });

  test('a submenu flips to the left at the right edge', () => {
    const at = place({ left: 750, top: 100, width: 200, height: 32 }, { width: 200, height: 100 }, screen,
      { side: 'right', align: 'start', gap: 2 });
    expect(at).toMatchObject({ left: 548, top: 100 });
  });

  test('always stays on screen', async () => {
    const n = (max: number): fc.Arbitrary<number> => fc.integer({ min: 0, max });
    await fc.assert(fc.property(
      n(1000), n(700), n(300), n(100), n(984), n(1500),
      fc.constantFrom('bottom', 'top', 'left', 'right'), fc.constantFrom('start', 'center', 'end'),
      (left, top, w, h, width, height, side, align) => {
        const at = place({ left, top, width: w, height: h }, { width, height }, screen, { side, align, gap: 4 });
        expect(at.left).toBeGreaterThanOrEqual(8);
        expect(at.top).toBeGreaterThanOrEqual(8);
        expect(at.left + width).toBeLessThanOrEqual(992);
        expect(at.top + Math.min(height, at.maxHeight)).toBeLessThanOrEqual(692);
      },
    ));
  });
});

describe('shortcuts', () => {
  const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
    key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra,
  });

  test('modifiers have to match exactly', () => {
    expect(matchesChord('a', press('a'))).toBe(true);
    expect(matchesChord('a', press('A', { shiftKey: true }))).toBe(false);
    expect(matchesChord('shift+a', press('A', { shiftKey: true }))).toBe(true);
    expect(matchesChord('mod+k', press('k', { ctrlKey: true }))).toBe(true);
    expect(matchesChord('k', press('k', { ctrlKey: true }))).toBe(false);
    expect(matchesChord('shift+delete', press('Delete', { shiftKey: true }))).toBe(true);
  });

  test('works with Caps Lock, other alphabets, and symbols that need Shift', () => {
    expect(matchesChord('q', press('Q'))).toBe(true);
    expect(matchesChord('q', press('й', { code: 'KeyQ' }))).toBe(true);
    expect(matchesChord('alt+p', press('π', { code: 'KeyP', altKey: true }))).toBe(true);
    // On a French keyboard the key at Q's position types "a".
    expect(matchesChord('q', press('a', { code: 'KeyQ' }))).toBe(false);
    expect(matchesChord('?', press('?', { shiftKey: true }))).toBe(true);
  });

  test('pairs', () => {
    expect(matchKeys('g h', press('g'), null)).toBe('started');
    expect(matchKeys('g h', press('h'), 'g')).toBe('done');
    expect(matchKeys('g h', press('h'), null)).toBeNull();
    expect(matchKeys('q', press('q'), 'g')).toBeNull();
  });

  test('no two shortcuts share keys, and none starts a pair by itself', () => {
    const all = SHORTCUT_IDS.flatMap((id) => shortcutEntry(id).keys);
    expect(new Set(all).size).toBe(all.length);
    const starts = new Set(all.filter((k) => k.includes(' ')).map((k) => k.split(' ')[0]));
    expect(all.filter((k) => starts.has(k))).toEqual([]);
  });

  test('display', () => {
    expect(formatKeys('mod+k')).toMatch(/^(Ctrl|⌘) K$/);
    expect(formatKeys('g h')).toBe('G then H');
  });
});

describe('addresses', () => {
  test('screens and tasks survive the round trip', () => {
    for (const route of [{ name: 'home' }, { name: 'upcoming' }, { name: 'project', id: 'a/b #ä' }] as const) {
      expect(parseHash(routeHash(route))).toEqual({ route, taskId: null });
    }
    expect(parseHash(taskHash('x@2026-01-01T10:00'))).toEqual({ route: null, taskId: 'x@2026-01-01T10:00' });
  });

  test('anything unknown leads Home', () => {
    for (const hash of ['', '#', '#/nope', '#/project/', '#/task', '#/%E0%A4%A']) {
      expect(parseHash(hash)).toEqual({ route: { name: 'home' }, taskId: null });
    }
  });
});

describe('project tree', () => {
  const clock = new ClockSource('test', () => 1);
  const ctx = { now: { date: '2026-03-11', time: '10:00' }, nowIso: '2026-03-11T10:00:00Z', clock, newId: () => String(Math.random()) };
  const run = (state: State, ...commands: Command[]): State =>
    commands.reduce((s, c) => execute(s, c, ctx).state, state);
  const add = (id: string, parentId: string | null = null): Command => ({ type: 'project.add', id, name: id, parentId });
  const base = run(emptyState(), { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true },
    add('a'), add('a1', 'a'), add('a2', 'a'), add('b'), add('c'));
  const outline = (s: State, folded?: Set<string>): string =>
    projectRows(s, folded).map((r) => '-'.repeat(r.depth) + r.project.id).join(' ');

  test('nests, folds, and leaves out the Inbox and archived projects', () => {
    expect(outline(base)).toBe('a -a1 -a2 b c');
    expect(outline(base, new Set(['a']))).toBe('a b c');
    expect(outline(run(base, { type: 'project.archive', id: 'b' }))).toBe('a -a1 -a2 c');
  });

  test('a second Inbox from another device stays reachable', () => {
    const patches = execute(base, { type: 'project.add', id: 'other', name: 'Inbox', isInbox: true }, ctx).patches;
    expect(outline(applyPatches(base, patches))).toContain('other');
  });

  test('dropping', () => {
    const rows = projectRows(base);
    const after = (id: string, over: string, zone: 'before' | 'inside' | 'after'): string => {
      const command = dropCommand(rows, id, over, zone);
      return command ? outline(run(base, command)) : 'refused';
    };
    expect(after('c', 'a', 'before')).toBe('c a -a1 -a2 b');
    expect(after('c', 'a1', 'after')).toBe('a -a1 -c -a2 b');
    expect(after('c', 'b', 'inside')).toBe('a -a1 -a2 b -c');
    expect(after('a1', 'b', 'after')).toBe('a -a2 b a1 c');
    expect(after('a', 'a1', 'inside')).toBe('refused');
    expect(after('a', 'a', 'before')).toBe('refused');
  });

  test('moving one step', () => {
    const rows = projectRows(base);
    expect(outline(run(base, stepCommand(rows, 'b', -1)!))).toBe('b a -a1 -a2 c');
    expect(outline(run(base, stepCommand(rows, 'a', 1)!))).toBe('b a -a1 -a2 c');
    expect(stepCommand(rows, 'c', 1)).toBeNull();
    expect(stepCommand(rows, 'a1', -1)).toBeNull();
  });
});

describe('colors', () => {
  const css = readFileSync(new URL('../src/ui/tokens.css', import.meta.url), 'utf8');
  const [dark = '', light = ''] = css.split(":root[data-theme='light']");
  const read = (block: string): Map<string, string> =>
    new Map([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{3,6});/g)].map((m) => [m[1]!, m[2]!]));
  const darkTokens = read(dark);
  const themes = { dark: darkTokens, light: new Map([...darkTokens, ...read(light)]) };

  const luminance = (hex: string): number => {
    const full = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1);
    const [r, g, b] = [0, 2, 4].map((i) => {
      const v = parseInt(full.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string): number => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
    return (x + 0.05) / (y + 0.05);
  };

  test.each(['dark', 'light'] as const)('%s text is readable', (theme) => {
    const t = themes[theme];
    const weak: string[] = [];
    const check = (fg: string, bg: string, min: number): void => {
      const c = contrast(t.get(fg)!, t.get(bg)!);
      if (c < min) weak.push(`${fg} on ${bg}: ${c.toFixed(2)}`);
    };
    const text = ['text', 'text-2', 'accent', 'danger', 'p1', 'p2', 'p3', 'p4', 'date-today', 'date-tomorrow', 'date-week', 'date-later', 'date-overdue', 'date-deadline'];
    for (const fg of text) for (const bg of ['page', 'raised']) check(fg, bg, 4.5);
    check('on-accent', 'accent-fill', 4.5);
    for (const p of [1, 2, 3, 4]) check('on-fill', `p${p}-fill`, 4.5);
    // The faint grey of the dark theme comes from the design guide; it is for hints, not for content.
    check('text-faint', 'page', theme === 'light' ? 4.5 : 4);
    check('active-text', 'active', 4);
    for (const { name } of PROJECT_COLORS) check(`project-${name}`, 'sidebar', 3);
    expect(weak).toEqual([]);
  });
});

test('project icons differ in name, label and picture', () => {
  for (const key of ['name', 'label', 'icon'] as const) expect(new Set(PROJECT_ICONS.map((i) => i[key])).size).toBe(PROJECT_ICONS.length);
});
