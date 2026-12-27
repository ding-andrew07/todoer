import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { keyboardHeight } from './keyboard.ts';
import { place } from './position.ts';
import type { Box, Placement } from './position.ts';

/** What a floating box is attached to: an element, or a point such as the mouse position. */
export type Anchor = Element | { x: number; y: number };

function boxOf(anchor: Anchor): Box {
  if (!(anchor instanceof Element)) return { left: anchor.x, top: anchor.y, width: 0, height: 0 };
  const { left, top, width, height } = anchor.getBoundingClientRect();
  return { left, top, width, height };
}

/** Keeps an element with `position: fixed` next to its anchor while either of them moves or resizes. */
export function useFloating(
  ref: RefObject<HTMLElement | null>, anchor: Anchor, { side, align, gap }: Placement,
): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let last = boxOf(anchor);
    const update = (): void => {
      // An anchor that left the page, such as a deleted row, keeps its last position.
      if (!(anchor instanceof Element) || anchor.isConnected) last = boxOf(anchor);
      element.style.maxHeight = 'none';
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      const at = place(last, size, { width: window.innerWidth, height: window.innerHeight - keyboardHeight() }, { side, align, gap });
      element.style.left = `${at.left}px`;
      element.style.top = `${at.top}px`;
      element.style.maxHeight = `${at.maxHeight}px`;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    const onScroll = (event: Event): void => {
      if (!element.contains(event.target as Node)) update();
    };
    window.addEventListener('resize', update);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [ref, anchor, side, align, gap]);
}
