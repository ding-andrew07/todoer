import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { topLayerId, useLayerId } from './layers.tsx';

/**
 * Calls `onAway` for a click outside the element. Clicks in a picker or menu above it do not count,
 * nor does the one that closes them.
 */
export function useClickAway(element: RefObject<HTMLElement | null>, onAway: () => void, enabled = true): void {
  const layer = useLayerId();
  const away = useRef(onAway);
  useEffect(() => {
    away.current = onAway;
  });
  useEffect(() => {
    if (!enabled) return;
    // Where the press began decides, so selecting text past the edge is no click outside.
    let outside = false;
    const onPointerDown = (event: PointerEvent): void => {
      outside = topLayerId() === layer && !element.current?.contains(event.target as Node);
    };
    // Not already on the press: what goes away then would move the page under the pointer, and the click would miss.
    const onClick = (): void => {
      if (outside) away.current();
      outside = false;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('click', onClick, true);
    };
  }, [element, layer, enabled]);
}
