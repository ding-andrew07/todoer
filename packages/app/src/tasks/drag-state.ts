let dragging = false;
let endedAt = 0;

export function setDragging(value: boolean): void {
  dragging = value;
  if (!value) endedAt = performance.now();
}

/** A finger held on something and let go this close by meant its menu, not a drag. */
const HOLD = 10;
export const isHold = (activator: Event, delta: { x: number; y: number }): boolean =>
  'touches' in activator && Math.hypot(delta.x, delta.y) < HOLD;

/** Also true right after a drag, for the click, right click or Escape that belongs to its end. */
export const isDragging = (): boolean => dragging || performance.now() - endedAt < 80;
