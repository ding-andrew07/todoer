/** Opens the pickers next to any element or point. The date picker is openDatePicker in shell/dialogs.ts. */
import type { ReactNode } from 'react';
import type { Priority } from '@todoer/core';
import { Flag } from 'lucide-react';
import { openCustom } from '../shell/dialogs.ts';
import { openMenu, Popover } from '../ui/index.ts';
import type { Anchor, MenuItem } from '../ui/index.ts';
import { AlertsPicker } from './AlertsPicker.tsx';
import type { AlertsPickerProps } from './AlertsPicker.tsx';
import { MovePicker } from './MovePicker.tsx';
import type { MovePickerProps } from './MovePicker.tsx';

export const PRIORITIES: readonly Priority[] = [1, 2, 3, 4];

export function PriorityFlag({ priority, size = 18 }: { priority: Priority; size?: number }): ReactNode {
  const color = `var(--p${priority})`;
  return <Flag size={size} color={color} fill={priority === 4 ? 'none' : color} aria-hidden="true" />;
}

type PriorityEntry = MenuItem & { icon: ReactNode };

/** The four choices, as menu items or for a row of icons in a task menu. Keys 1 to 4 pick one. */
export function priorityItems(value: Priority | null, onPick: (priority: Priority) => void): PriorityEntry[] {
  return PRIORITIES.map((p) => ({
    label: `Priority ${p}`, icon: <PriorityFlag priority={p} />, accessKey: String(p), checked: p === value, onSelect: () => onPick(p),
  }));
}

export function openPriorityPicker(anchor: Anchor, { value, onPick }: { value: Priority | null; onPick: (priority: Priority) => void }): void {
  openMenu({ anchor, label: 'Priority', items: priorityItems(value, onPick) });
}

export const openAlertsPicker = (anchor: Anchor, props: Omit<AlertsPickerProps, 'onClose'>): (() => void) =>
  openCustom((close) => (
    <Popover anchor={anchor} onClose={close} label="Alerts" width={250}><AlertsPicker {...props} onClose={close} /></Popover>
  ));

/** "Move to": onPick gets a project and maybe a section. */
export const openMovePicker = (anchor: Anchor, props: Omit<MovePickerProps, 'onClose'>): (() => void) =>
  openCustom((close) => (
    <Popover anchor={anchor} onClose={close} label="Move to" width={280}><MovePicker {...props} onClose={close} /></Popover>
  ));
