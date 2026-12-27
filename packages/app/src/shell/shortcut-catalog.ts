/**
 * Every keyboard shortcut of the app. A component gives one a meaning with useShortcut(id, handler).
 *
 * Keys: modifiers joined with "+" ("mod" is Ctrl, or Cmd on a Mac), then a space between keys that
 * are pressed one after the other: "g h". Several entries are alternatives.
 */
interface Entry {
  group: 'General' | 'Go to' | 'Tasks' | 'Views';
  label: string;
  keys: readonly [string, ...string[]];
  /** Keeps firing while the key is held down. */
  repeat?: boolean;
}

export const SHORTCUTS = {
  'app.search': { group: 'General', label: 'Search', keys: ['mod+k'] },
  'app.undo': { group: 'General', label: 'Undo', keys: ['z', 'mod+z'] },
  'app.sidebar': { group: 'General', label: 'Show or hide the sidebar', keys: ['m'] },
  'app.shortcuts': { group: 'General', label: 'Keyboard shortcuts', keys: ['?'] },
  'go.home': { group: 'Go to', label: 'Home', keys: ['g h'] },
  'go.inbox': { group: 'Go to', label: 'Uncategorized', keys: ['g i'] },
  'go.upcoming': { group: 'Go to', label: 'Calendar', keys: ['g u'] },
  'go.project': { group: 'Go to', label: 'A project', keys: ['g p'] },
  'task.quickAdd': { group: 'Tasks', label: 'Add task', keys: ['q'] },
  'task.addBottom': { group: 'Tasks', label: 'Add task at the bottom of the list', keys: ['a'] },
  'task.addTop': { group: 'Tasks', label: 'Add task at the top of the list', keys: ['shift+a'] },
  'task.next': { group: 'Tasks', label: 'Next task', keys: ['j', 'arrowdown'], repeat: true },
  'task.previous': { group: 'Tasks', label: 'Previous task', keys: ['k', 'arrowup'], repeat: true },
  'task.open': { group: 'Tasks', label: 'Open task', keys: ['enter'] },
  'task.complete': { group: 'Tasks', label: 'Complete task', keys: ['e'] },
  'task.edit': { group: 'Tasks', label: 'Edit task', keys: ['mod+e'] },
  'task.date': { group: 'Tasks', label: 'Set date', keys: ['t'] },
  'task.noDate': { group: 'Tasks', label: 'Remove date', keys: ['shift+t'] },
  'task.deadline': { group: 'Tasks', label: 'Set deadline', keys: ['d'] },
  'task.noDeadline': { group: 'Tasks', label: 'Remove deadline', keys: ['shift+d'] },
  'task.priority': { group: 'Tasks', label: 'Set priority', keys: ['y'] },
  'task.move': { group: 'Tasks', label: 'Move to a project', keys: ['v'] },
  'task.select': { group: 'Tasks', label: 'Select task', keys: ['x'] },
  'task.selectAll': { group: 'Tasks', label: 'Select all tasks', keys: ['mod+a'] },
  'task.indent': { group: 'Tasks', label: 'Make subtask', keys: ['mod+]'] },
  'task.outdent': { group: 'Tasks', label: 'Move out one level', keys: ['mod+['] },
  'task.collapse': { group: 'Tasks', label: 'Show or hide subtasks', keys: ['shift+e'] },
  'task.delete': { group: 'Tasks', label: 'Delete task', keys: ['shift+delete'] },
  'view.addSection': { group: 'Views', label: 'Add section', keys: ['s'] },
  'view.addProject': { group: 'Views', label: 'Add project', keys: ['alt+p'] },
  'view.layout': { group: 'Views', label: 'Change layout', keys: ['shift+v'] },
  'view.previousPeriod': { group: 'Views', label: 'Previous month or week', keys: ['shift+arrowleft'], repeat: true },
  'view.nextPeriod': { group: 'Views', label: 'Next month or week', keys: ['shift+arrowright'], repeat: true },
} as const satisfies Record<string, Entry>;

export type ShortcutId = keyof typeof SHORTCUTS;

export const shortcutEntry = (id: ShortcutId): Entry => SHORTCUTS[id];
export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[];

const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent);

const NAMES: Record<string, string> = {
  mod: isMac ? '⌘' : 'Ctrl', shift: 'Shift', alt: isMac ? '⌥' : 'Alt', enter: 'Enter', delete: 'Delete',
  arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
};

/** The first key of a shortcut for display, such as "Ctrl K" or "G then H". Pass it to tooltips and menus. */
export function keysFor(id: ShortcutId): string {
  return formatKeys(shortcutEntry(id).keys[0]);
}

export function formatKeys(keys: string): string {
  return keys.split(' ')
    .map((chord) => chord.split('+').map((part) => NAMES[part] ?? part.toUpperCase()).join(' '))
    .join(' then ');
}
