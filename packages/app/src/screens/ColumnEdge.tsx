import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { clampWidth, MAX_WIDTH, MIN_WIDTH } from './board-widths.ts';
import css from './Board.module.css';

interface ColumnEdgeProps {
  /** Title of the column. */
  title: string;
  width: number;
  /** How many columns up to this edge change with it, so it stays under the pointer. */
  moving: number;
  /** Shows a width while dragging, without saving it. */
  onPreview: (width: number) => void;
  /** Null: back to the usual width. */
  onChange: (width: number | null) => void;
}

const KEY_STEP = 20;

/** The gap right of a column: dragging it changes the width, a double click takes that back. */
export function ColumnEdge({ title, width, moving, onPreview, onChange }: ColumnEdgeProps): ReactNode {
  const drag = useRef<{ x: number; from: number; width: number } | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    // Otherwise the mouse selects text on its way.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, from: width, width };
  };
  const onPointerMove = (event: PointerEvent): void => {
    const now = drag.current;
    if (!now) return;
    now.width = clampWidth(now.from + (event.clientX - now.x) / moving);
    onPreview(now.width);
  };
  const end = (keep: boolean): void => {
    const now = drag.current;
    drag.current = null;
    if (!now || now.width === now.from) return;
    if (keep) onChange(now.width);
    else onPreview(now.from);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const by = event.key === 'ArrowRight' ? KEY_STEP : event.key === 'ArrowLeft' ? -KEY_STEP : 0;
    if (by === 0 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    onChange(clampWidth(width + by));
  };
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={`Width of ${title}`} tabIndex={0} className={css.edge}
      aria-valuenow={width} aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => end(true)} onPointerCancel={() => end(false)}
      onDoubleClick={() => onChange(null)} onKeyDown={onKeyDown}
    />
  );
}
