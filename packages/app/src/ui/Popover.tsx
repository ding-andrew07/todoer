import { useEffect, useRef } from 'react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { cx } from './cx.ts';
import { useFloating } from './floating.ts';
import type { Anchor } from './floating.ts';
import { Layer } from './layers.tsx';
import type { Align, Side } from './position.ts';
import css from './Popover.module.css';

interface PopoverProps {
  anchor: Anchor;
  onClose: () => void;
  children: ReactNode;
  /** Name for screen readers. */
  label: string;
  side?: Side;
  align?: Align;
  gap?: number;
  width?: number;
  className?: string;
  /**
   * False for suggestions while typing: focus stays in the field, the page stays usable, and a
   * press outside both the popover and the anchor closes it.
   */
  modal?: boolean;
  /** Out of sight, but still there: while something is dragged out of it. */
  hidden?: boolean;
}

/**
 * A panel attached to an element or point. Focus moves to the element marked `data-autofocus`, or
 * to the panel. On phones it becomes a sheet at the bottom of the screen, unless it is not modal.
 */
export function Popover(props: PopoverProps): ReactNode {
  const { anchor, onClose, children, label, side = 'bottom', align = 'start', gap = 4, width, className, modal = true, hidden = false } = props;
  const panel = useRef<HTMLDivElement>(null);
  useFloating(panel, anchor, { side, align, gap });
  useOutsidePress(panel, anchor, onClose, !modal);
  const style: CSSProperties = { width };
  return (
    <Layer onEscape={onClose} panel={panel} takeFocus={modal}>
      {modal && <Backdrop onClose={onClose} hidden={hidden} />}
      <div
        ref={panel} role={modal ? 'dialog' : undefined} aria-label={modal ? label : undefined} tabIndex={-1}
        className={cx(css.panel, modal && css.sheet, hidden && css.hidden, className)} style={style}
      >
        {children}
      </div>
    </Layer>
  );
}

/** Covers the page, so that the click which closes a menu does not also press what lies under it. */
export function Backdrop({ onClose, dim = false, hidden = false }: { onClose: () => void; dim?: boolean; hidden?: boolean }): ReactNode {
  const onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    onClose();
  };
  return <div className={cx(css.backdrop, dim && css.dim, hidden && css.hidden)} data-backdrop="" onClick={onClose} onContextMenu={onContextMenu} />;
}

function useOutsidePress(
  panel: { current: HTMLElement | null }, anchor: Anchor, onClose: () => void, enabled: boolean,
): void {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!enabled) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || (anchor instanceof Element && anchor.contains(target))) return;
      close.current();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [panel, anchor, enabled]);
}
