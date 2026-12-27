import type { Id } from '@todoer/core';
import { getSettings, updateSettings } from '../data/settings.ts';
import type { BoardWidths } from '../data/settings.ts';

export const NORMAL_WIDTH = 260;
export const MIN_WIDTH = 200;
export const MAX_WIDTH = 800;

export const WIDTHS: readonly { value: string; label: string }[] = [
  { value: '220', label: 'Narrow' },
  { value: String(NORMAL_WIDTH), label: 'Normal' },
  { value: '340', label: 'Wide' },
  { value: '440', label: 'Extra wide' },
];

export const clampWidth = (width: number): number => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));

/** One width for the whole board. Sections that had their own follow it again. */
export function setBoardWidth(projectId: Id, width: number): void {
  save(projectId, { all: width, own: {} });
}

/** Null: as wide as the others. */
export function setColumnWidth(projectId: Id, column: string, width: number | null): void {
  const { all, own } = getSettings().boardWidths[projectId] ?? NONE;
  const { [column]: _, ...others } = own;
  save(projectId, { all, own: width === null ? others : { ...others, [column]: width } });
}

export const NONE: BoardWidths = { all: NORMAL_WIDTH, own: {} };

function save(projectId: Id, widths: BoardWidths): void {
  const { [projectId]: _, ...others } = getSettings().boardWidths;
  const plain = widths.all === NORMAL_WIDTH && Object.keys(widths.own).length === 0;
  updateSettings({ boardWidths: plain ? others : { ...others, [projectId]: widths } });
}
