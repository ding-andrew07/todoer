/**
 * Opens dialogs from anywhere, without passing state around. DialogHost shows them.
 * openTask lives in router.ts, because a task has an address.
 */
import type { ReactNode } from 'react';
import type { Anchor } from '../ui/index.ts';
import type { DatePickerProps } from '../quickadd/DatePicker.tsx';
import type { QuickAddProps } from '../quickadd/QuickAdd.tsx';
import type { ProjectEditorProps } from '../screens/ProjectEditor.tsx';
import type { SearchProps } from '../screens/Search.tsx';
import type { SettingsProps } from '../screens/Settings.tsx';

type Open<P> = Omit<P, 'onClose'>;
/** Omit would merge the variants of a union. */
type DatePickerOpen = DatePickerProps extends infer P ? P extends unknown ? Omit<P, 'onClose'> : never : never;

export interface ConfirmOptions {
  title: string;
  body?: string;
  confirmLabel: string;
  /** Default: "Cancel". */
  cancelLabel?: string;
  danger?: boolean;
}

export type OpenDialog =
  | { name: 'quickAdd'; props: Open<QuickAddProps> }
  | { name: 'datePicker'; anchor: Anchor; props: DatePickerOpen }
  | { name: 'search'; props: Open<SearchProps> }
  | { name: 'projectEditor'; props: Open<ProjectEditorProps> }
  | { name: 'settings'; props: Open<SettingsProps> }
  | { name: 'shortcuts' }
  | { name: 'confirm'; props: ConfirmOptions; answer: (yes: boolean) => void }
  | { name: 'custom'; render: (close: () => void) => ReactNode };

export interface DialogEntry {
  id: number;
  dialog: OpenDialog;
}

let entries: readonly DialogEntry[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function update(next: readonly DialogEntry[]): void {
  entries = next;
  for (const listener of [...listeners]) listener();
}

export const getDialogs = (): readonly DialogEntry[] => entries;

export function subscribeDialogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function closeDialog(id: number): void {
  update(entries.filter((e) => e.id !== id));
}

function open(dialog: OpenDialog): () => void {
  const id = nextId++;
  // One of a kind at a time, but questions and custom ones can stack.
  const stacks = dialog.name === 'custom' || dialog.name === 'confirm';
  const others = entries.filter((e) => stacks || e.dialog.name !== dialog.name);
  update([...others, { id, dialog }]);
  return () => closeDialog(id);
}

export const openQuickAdd = (props: Open<QuickAddProps> = {}): (() => void) => open({ name: 'quickAdd', props });
/** Opens the date picker next to an element or point. */
export const openDatePicker = (anchor: Anchor, props: DatePickerOpen): (() => void) =>
  open({ name: 'datePicker', anchor, props });
export const openSearch = (props: Open<SearchProps> = {}): (() => void) => open({ name: 'search', props });
export const openProjectEditor = (props: Open<ProjectEditorProps> = {}): (() => void) => open({ name: 'projectEditor', props });
export const openSettings = (props: Open<SettingsProps> = {}): (() => void) => open({ name: 'settings', props });
export const openShortcuts = (): (() => void) => open({ name: 'shortcuts' });

/** For dialogs and popovers of one screen: render a Dialog or Popover and give it `close`. */
export const openCustom = (render: (close: () => void) => ReactNode): (() => void) => open({ name: 'custom', render });

/** Asks a yes or no question. Resolves false when dismissed. */
export function confirm(props: ConfirmOptions): Promise<boolean> {
  return new Promise((answer) => open({ name: 'confirm', props, answer }));
}

/** The usual question before deleting a project or section. */
export function confirmDelete(what: string, name: string): Promise<boolean> {
  return confirm({ title: `Delete ${what}?`, body: `"${name}" and all its tasks will be deleted.`, confirmLabel: 'Delete', danger: true });
}

