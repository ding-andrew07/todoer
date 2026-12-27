/** Sections below each other in one column of a board. */
import type { Id } from '@todoer/core';
import { newId } from '../data/index.ts';
import { getSettings, updateSettings } from '../data/settings.ts';
import type { BoardStacks } from '../data/settings.ts';
import { setColumnWidth } from './board-widths.ts';

export type Side = 'left' | 'right' | 'above' | 'below';

/** Neighbours with the same stack share a column, so the sections keep one order whatever the layout. */
export function columnsOf(keys: readonly string[], stacks: BoardStacks): string[][] {
  const columns: string[][] = [];
  for (const key of keys) {
    const last = columns.at(-1);
    if (last && stacks[key] !== undefined && stacks[key] === stacks[last[0]!]) last.push(key);
    else columns.push([key]);
  }
  return columns;
}

interface Drop {
  /** The sections on screen, and all of them, in order. "none" is always the first. */
  shown: readonly string[];
  all: readonly string[];
  stacks: BoardStacks;
  item: string;
  over: string;
  side: Side;
}

/** Left and right mean beside the whole column. Null when the drop changes nothing. */
export function dropSection({ shown, all, stacks, item, over, side }: Drop): { before: Id | null; stacks: BoardStacks } | null {
  const after = (key: string): Id | null => {
    const others = all.filter((k) => k !== item);
    return others[others.indexOf(key) + 1] ?? null;
  };
  if (side === 'above' || side === 'below') {
    if (over === item) return null;
    const stack = stacks[over] ?? newId();
    return { before: side === 'above' && over !== 'none' ? over : after(over), stacks: { ...stacks, [over]: stack, [item]: stack } };
  }
  const column = columnsOf(shown, stacks).find((keys) => keys.includes(over))?.filter((key) => key !== item) ?? [];
  if (column.length === 0) return null;
  const { [item]: _, ...others } = stacks;
  return { before: side === 'left' && column[0] !== 'none' ? column[0]! : after(column.at(-1)!), stacks: others };
}

/** What the width of a column is kept under: it stays when its first section leaves. */
export const widthKey = (key: string, stacks: BoardStacks): string => stacks[key] ?? key;

/** `over` is the section that was dropped on: a stack that begins there is as wide as it was. */
export function saveStacks(projectId: Id, stacks: BoardStacks, over: string): void {
  const { boardStacks, boardWidths } = getSettings();
  const isNew = boardStacks[projectId]?.[over] === undefined;
  updateSettings({ boardStacks: { ...boardStacks, [projectId]: stacks } });
  const stack = stacks[over];
  const width = boardWidths[projectId]?.own[over];
  if (isNew && stack !== undefined && width !== undefined) setColumnWidth(projectId, stack, width);
}
