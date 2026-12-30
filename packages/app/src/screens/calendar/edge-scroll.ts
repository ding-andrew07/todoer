import { useRef } from 'react';
import type { RefObject } from 'react';
import type { Point } from '../drag.tsx';

/** The edge reaches this far into the grid, and out of it without end. */
const EDGE = 44;
/** Shorter, and a drop on the last week would move the page by accident. */
const WAIT = 300;
/** Pixels per second where the edge begins, and at its end. */
const SLOW = 120;
const FAST = 700;

/** Scrolls the weeks while a dragged task is held at the top or bottom. For DragArea; idle while there is no grid. */
export function useEdgeScroll(grid: RefObject<HTMLElement | null>): { onMove: (at: Point) => void; onEnd: () => void } {
  const drag = useRef<{ from: Point; at: Point; since: number | null; last: number; frame: number } | null>(null);

  /** From -1, up at full speed, to 1. */
  const pull = ({ from, at }: { from: Point; at: Point }): number => {
    // A finger held still opens the menu, wherever the task is.
    if (!grid.current || Math.hypot(at.x - from.x, at.y - from.y) < 10) return 0;
    const box = grid.current.getBoundingClientRect();
    if (at.x < box.left || at.x > box.right) return 0;
    // The week has its days and what lasts all day stuck to the top: a place to drop on, not an edge.
    const stuck = grid.current.querySelector<HTMLElement>('[data-stuck]')?.offsetHeight ?? 0;
    const top = box.top + stuck;
    if (stuck > 0 && at.y < top) return 0;
    const down = at.y - (box.bottom - EDGE);
    const up = top + EDGE - at.y;
    return down > 0 ? Math.min(1, down / EDGE) : up > 0 ? -Math.min(1, up / EDGE) : 0;
  };
  const step = (time: number): void => {
    const now = drag.current;
    if (!now) return;
    const by = pull(now);
    if (by === 0) {
      now.since = null;
      now.frame = 0;
      return;
    }
    now.since ??= time;
    if (time - now.since >= WAIT) {
      const speed = Math.sign(by) * (SLOW + (FAST - SLOW) * Math.abs(by));
      grid.current!.scrollBy({ top: (speed * Math.min(50, time - now.last)) / 1000, behavior: 'instant' });
    }
    now.last = time;
    now.frame = requestAnimationFrame(step);
  };
  return {
    onMove: (at) => {
      if (drag.current) drag.current.at = at;
      else drag.current = { from: at, at, since: null, last: 0, frame: 0 };
      if (drag.current.frame === 0) drag.current.frame = requestAnimationFrame(step);
    },
    onEnd: () => {
      cancelAnimationFrame(drag.current?.frame ?? 0);
      drag.current = null;
    },
  };
}
