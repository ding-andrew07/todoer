import { useRef } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { cx } from './cx.ts';
import { Layer } from './layers.tsx';
import css from './Dialog.module.css';

interface DialogProps {
  /** Name for screen readers. */
  label: string;
  /**
   * Escape or a click beside the dialog asks to close. The caller decides, so it can first ask
   * whether to throw away unsaved text.
   */
  onClose: () => void;
  children: ReactNode;
  width?: number;
  height?: number;
  /** Distance from the top of the window in px; centered when left out. */
  top?: number;
  /** False shows the page behind undimmed. */
  dim?: boolean;
  /** See Layer. */
  hasAddress?: boolean;
  className?: string;
}

/**
 * A modal dialog. Mark the element to focus first with `data-autofocus` (not React's autoFocus,
 * which runs before the dialog has noted where to return focus to). On phones it is a bottom sheet.
 */
export function Dialog({ label, onClose, children, width = 560, height, top, dim = true, hasAddress, className }: DialogProps): ReactNode {
  const panel = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  // Selecting text and letting go beside the dialog also produces a click there, which must not close it.
  const onPointerDown = (event: PointerEvent): void => {
    pressed.current = event.target === event.currentTarget;
  };
  return (
    <Layer onEscape={onClose} panel={panel} hasAddress={hasAddress}>
      <div
        className={cx(css.screen, dim && css.dim, top === undefined && css.centered)}
        style={{ paddingTop: top }}
        onPointerDown={onPointerDown}
        onClick={(event) => {
          if (pressed.current && event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
          className={cx(css.panel, className)} style={{ width, height }}
        >
          {children}
        </div>
      </div>
    </Layer>
  );
}
