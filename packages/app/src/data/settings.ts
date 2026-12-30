import { useSyncExternalStore } from 'react';
import type { Id } from '@todoer/core';

/** Column widths of a board in pixels. */
export interface BoardWidths {
  all: number;
  /** Columns with a width of their own, by section or stack. */
  own: Record<string, number>;
}

/** The stack each section of a board is in, for those that share a column. */
export type BoardStacks = Record<string, string>;

/** How many tasks Upcoming on Home can show. */
export const DEADLINE_COUNTS = [5, 10, 20, 50, 'all'] as const;
export type DeadlineCount = (typeof DEADLINE_COUNTS)[number];

/** Preferences of this device. They are not synced. */
export interface Settings {
  theme: 'dark' | 'light' | 'system';
  sidebarOpen: boolean;
  /** Projects whose subprojects are hidden in the sidebar. */
  foldedProjects: Id[];
  dailyGoal: number;
  weeklyGoal: number;
  /** First day of the week in calendars and for the weekly goal: 0 is Sunday, 1 Monday, 6 Saturday. */
  weekStart: 0 | 1 | 6;
  upcomingLayout: 'month' | 'week' | 'list';
  homeDeadlines: DeadlineCount;
  /** Whether Home shows who it is time to be in touch with. */
  homePeople: boolean;
  /** By project, for boards that are not as usual. */
  boardWidths: Record<Id, BoardWidths>;
  boardStacks: Record<Id, BoardStacks>;
  /** Turned on here. The browser may since have taken the permission back. */
  alerts: boolean;
  /** Most recent first; ids of tasks and projects opened lately. */
  recent: { type: 'task' | 'project'; id: Id }[];
}

const DEFAULTS: Settings = {
  theme: 'dark',
  sidebarOpen: true,
  foldedProjects: [],
  dailyGoal: 5,
  weeklyGoal: 25,
  weekStart: 0,
  upcomingLayout: 'month',
  homeDeadlines: 5,
  homePeople: true,
  boardWidths: {},
  boardStacks: {},
  alerts: false,
  recent: [],
};

const KEY = 'todoer.settings';

function read(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>) };
  } catch {
    return DEFAULTS;
  }
}

let current: Settings | null = null;
const listeners = new Set<() => void>();

export function getSettings(): Settings {
  return (current ??= read());
}

export function updateSettings(change: Partial<Settings>): void {
  // Reads again, because another tab may have changed something else meanwhile.
  current = { ...read(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch { /* the setting then lasts until the window closes */ }
  for (const listener of [...listeners]) listener();
}

const RECENT_LIMIT = 12;

export function noteRecent(type: 'task' | 'project', id: Id): void {
  const { recent } = getSettings();
  if (recent[0]?.type === type && recent[0].id === id) return;
  updateSettings({ recent: [{ type, id }, ...recent.filter((r) => r.type !== type || r.id !== id)].slice(0, RECENT_LIMIT) });
}

export function subscribeSettings(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', reread);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', reread);
  };
}

function reread(event: StorageEvent): void {
  if (event.key !== KEY) return;
  current = read();
  for (const listener of [...listeners]) listener();
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribeSettings, getSettings);
}
