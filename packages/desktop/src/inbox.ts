import type { ClockSource, Patch, State } from '@todoer/core';

/** The Inbox every new device makes for itself; an import brings another one. */
const DEFAULT_INBOX = 'inbox';

/**
 * What makes one Inbox out of several after two sides with data were joined. The choice depends only on the
 * ids and agrees with the app, so devices that do this at the same time agree. Tasks need no change: core
 * shows those of a deleted project in the Inbox, and rewriting them could undo a move made on an offline phone.
 * Sections would disappear, so they move.
 */
export function inboxPatches(state: State, clock: ClockSource): Patch[] {
  const all = [...state.projects.values()].filter((p) => p.isInbox).sort((a, b) => (a.id < b.id ? -1 : 1));
  const live = all.filter((p) => !p.deleted);
  const keep = live.find((p) => p.id !== DEFAULT_INBOX) ?? live[0];
  if (!keep) return [];
  const others = new Set(all.filter((p) => p !== keep).map((p) => p.id));
  return [
    ...[...state.sections.values()]
      .filter((s) => !s.deleted && others.has(s.projectId))
      .map((s): Patch => ({ type: 'section', id: s.id, fields: { projectId: keep.id }, clock: clock.next() })),
    ...live
      .filter((p) => p !== keep)
      .map((p): Patch => ({ type: 'project', id: p.id, fields: { deleted: true }, clock: clock.next() })),
  ];
}
