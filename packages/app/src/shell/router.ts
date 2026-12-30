import { useSyncExternalStore } from 'react';
import type { MouseEvent } from 'react';
import type { Id } from '@todoer/core';
import { withoutGuard } from '../ui/back.ts';

/** The screens. The address is kept in the hash, so any server and the desktop window can serve the app. */
export type Route =
  | { name: 'home' | 'inbox' | 'upcoming' | 'search' | 'completed' | 'deleted' }
  | { name: 'project'; id: Id };

export interface Location {
  /** The screen, or null when a task was opened by link and nothing lies behind it yet. */
  route: Route | null;
  /** The task shown in a dialog above the screen. */
  taskId: Id | null;
}

const PLAIN = ['home', 'inbox', 'upcoming', 'search', 'completed', 'deleted'] as const;
const HOME: Route = { name: 'home' };

export function routeHash(route: Route): string {
  return route.name === 'project' ? `#/project/${encodeURIComponent(route.id)}` : `#/${route.name}`;
}

export const taskHash = (id: Id): string => `#/task/${encodeURIComponent(id)}`;

/** A full link to a task, for "Copy link". */
export function taskLink(id: Id): string {
  return new URL(taskHash(id), window.location.href).href;
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function parseHash(hash: string): Location {
  const [name = '', id = ''] = hash.replace(/^#?\/?/, '').split('/');
  if (name === 'task' && id !== '') return { route: null, taskId: decode(id) };
  if (name === 'project' && id !== '') return { route: { name, id: decode(id) }, taskId: null };
  const plain = PLAIN.find((p) => p === name);
  return { route: plain ? { name: plain } : HOME, taskId: null };
}

/** Kept in the history entry of a task, so back, forward and reload show the right screen behind it. */
interface Entry {
  behind?: string;
}

const entry = (): Entry => (history.state as Entry | null) ?? {};

const listeners = new Set<() => void>();
let cached: { key: string; location: Location } | null = null;

export function getLocation(): Location {
  const { behind } = entry();
  const key = `${window.location.hash} ${behind ?? ''}`;
  if (cached?.key !== key) {
    const location = parseHash(window.location.hash);
    if (location.taskId !== null && behind !== undefined) location.route = parseHash(behind).route;
    cached = { key, location };
  }
  return cached.location;
}

function changed(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('popstate', changed);
    window.addEventListener('hashchange', changed);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('popstate', changed);
    window.removeEventListener('hashchange', changed);
  };
}

export function useLocation(): Location {
  return useSyncExternalStore(subscribe, getLocation);
}

export function navigate(route: Route, { replace = false } = {}): void {
  const hash = routeHash(route);
  withoutGuard(() => {
    if (hash === window.location.hash) return;
    if (replace) history.replaceState(null, '', hash);
    else history.pushState(null, '', hash);
    changed();
  });
}

/** Props of an `<a>` to a screen. Left to the browser, a tap right after closing a sheet could be undone by its history entry. */
export function linkTo(route: Route, onFollow?: () => void): { href: string; onClick: (event: MouseEvent) => void } {
  return {
    href: routeHash(route),
    onClick(event) {
      onFollow?.();
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(route);
    },
  };
}

let siblings: readonly Id[] = [];

/** The tasks the open task can step through with previous and next. */
export const taskSiblings = (): readonly Id[] => siblings;

/**
 * Shows a task in its dialog above the current screen. `among` lists the tasks of the view it was
 * opened from, in order. From one task to another the dialog stays, so closing it always leads back
 * to the screen.
 */
export function openTask(id: Id, among?: readonly Id[]): void {
  withoutGuard(() => {
    if (among) siblings = among;
    const { route, taskId } = getLocation();
    if (taskId === id) return;
    if (taskId === null) {
      if (!among) siblings = [];
      history.pushState({ behind: routeHash(route ?? HOME) } satisfies Entry, '', taskHash(id));
    } else {
      history.replaceState(history.state, '', taskHash(id));
    }
    changed();
  });
}

/** Puts a screen behind a task that was opened by link, so the back button of a phone leads there and not out of the app. */
export function putBehind(route: Route): void {
  const hash = window.location.hash;
  if (getLocation().taskId === null || entry().behind !== undefined) return;
  history.replaceState(null, '', routeHash(route));
  history.pushState({ behind: routeHash(route) } satisfies Entry, '', hash);
  changed();
}

/** Closes the task dialog. `fallback` is the screen to show when the task was opened by link. */
export function closeTask(fallback: Route = HOME): void {
  withoutGuard(() => {
    if (getLocation().taskId === null) return;
    if (entry().behind !== undefined) history.back();
    else navigate(fallback, { replace: true });
  });
}
