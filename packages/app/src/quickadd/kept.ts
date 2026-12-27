/**
 * Unfinished text of the editors, so a change of screen or a reload does not lose it. Kept for this
 * tab only, in sessionStorage; an editor leaves the list when it is saved, discarded or empty.
 */
import type { Position } from '@todoer/core';
import type { Draft } from './draft.ts';

export interface Kept {
  first: Draft;
  draft: Draft;
  position?: Position;
  /** What the owner needs to open the editor again. */
  editor: unknown;
}

const KEY = 'todoer.unfinished';

function read(): Record<string, Kept> {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Record<string, Kept>;
  } catch {
    return {};
  }
}

function write(all: Record<string, Kept>): void {
  try {
    if (Object.keys(all).length === 0) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(all));
  } catch { /* then the text lives as long as its editor */ }
}

export const getKept = (id: string): Kept | undefined => read()[id];

export const keep = (id: string, kept: Kept): void => write({ ...read(), [id]: kept });

/** Forgets one, or with `under` all whose id starts with it. */
export function forget(id: string, under = false): void {
  const all = Object.entries(read());
  const rest = all.filter(([key]) => (under ? !key.startsWith(id) : key !== id));
  if (rest.length < all.length) write(Object.fromEntries(rest));
}

/** The editors whose id starts with a prefix, oldest first. */
export const keptUnder = (prefix: string): unknown[] =>
  Object.entries(read()).filter(([key]) => key.startsWith(prefix)).map(([, { editor }]) => editor);
