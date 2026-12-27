export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type Side = 'bottom' | 'top' | 'right' | 'left';
export type Align = 'start' | 'center' | 'end';

export interface Placement {
  side: Side;
  align: Align;
  gap: number;
}

const MARGIN = 8;

/**
 * Where to put a floating box next to its anchor. It flips to the other side when that has more
 * room, then slides along so it stays on screen. A box taller than the screen gets a maxHeight.
 */
export function place(
  anchor: Box,
  size: { width: number; height: number },
  screen: { width: number; height: number },
  { side, align, gap }: Placement,
): { left: number; top: number; maxHeight: number } {
  const vertical = side === 'bottom' || side === 'top';
  const before = (vertical ? anchor.top : anchor.left) - gap - MARGIN;
  const after = vertical
    ? screen.height - anchor.top - anchor.height - gap - MARGIN
    : screen.width - anchor.left - anchor.width - gap - MARGIN;
  const need = vertical ? size.height : size.width;
  const wantsAfter = side === 'bottom' || side === 'right';
  const goesAfter = wantsAfter ? need <= after || after >= before : need > before && after > before;

  const along = (start: number, length: number, own: number): number =>
    align === 'start' ? start : align === 'end' ? start + length - own : start + (length - own) / 2;
  const maxHeight = Math.max(0, screen.height - 2 * MARGIN);
  const height = Math.min(size.height, maxHeight);

  let left: number;
  let top: number;
  if (vertical) {
    left = along(anchor.left, anchor.width, size.width);
    top = goesAfter ? anchor.top + anchor.height + gap : anchor.top - gap - height;
  } else {
    top = along(anchor.top, anchor.height, height);
    left = goesAfter ? anchor.left + anchor.width + gap : anchor.left - gap - size.width;
  }
  const clamp = (value: number, max: number): number => Math.max(MARGIN, Math.min(value, max));
  return {
    left: clamp(left, screen.width - size.width - MARGIN),
    top: clamp(top, screen.height - height - MARGIN),
    maxHeight,
  };
}
