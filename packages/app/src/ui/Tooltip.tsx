import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useFloating } from './floating.ts';
import { Keys } from './Keys.tsx';
import css from './Tooltip.module.css';

const DELAY = 500;

/** Shows the tooltips set with tip(). Rendered once, by the shell. */
export function TooltipHost(): ReactNode {
  const [target, setTarget] = useState<Element | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over: Element | null = null;
    const show = (element: Element | null, delay: number): void => {
      if (element === over) return;
      over = element;
      clearTimeout(timer);
      setTarget(null);
      if (element) timer = setTimeout(() => setTarget(element), delay);
    };
    const find = (event: Event): Element | null =>
      event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    const onOver = (event: PointerEvent): void => {
      if (event.pointerType === 'mouse') show(find(event), DELAY);
    };
    const onFocus = (event: FocusEvent): void => {
      const element = find(event);
      if (element === event.target && element?.matches(':focus-visible')) show(element, DELAY);
    };
    const hide = (): void => {
      clearTimeout(timer);
      setTarget(null);
    };
    const onLeave = (): void => show(null, 0);
    const options = { capture: true, passive: true };
    document.addEventListener('pointerover', onOver, options);
    document.documentElement.addEventListener('pointerleave', onLeave);
    document.addEventListener('focusin', onFocus, options);
    document.addEventListener('focusout', onLeave, options);
    for (const type of ['pointerdown', 'keydown', 'scroll']) document.addEventListener(type, hide, options);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerover', onOver, options);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('focusin', onFocus, options);
      document.removeEventListener('focusout', onLeave, options);
      for (const type of ['pointerdown', 'keydown', 'scroll']) document.removeEventListener(type, hide, options);
    };
  }, []);

  return target?.isConnected ? <Bubble key={target.getAttribute('data-tip')} target={target} /> : null;
}

function Bubble({ target }: { target: Element }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useFloating(ref, target, { side: 'bottom', align: 'center', gap: 6 });
  const keys = target.getAttribute('data-tip-keys');
  // The label is already the element's accessible name or repeats its text.
  return createPortal(
    <div ref={ref} className={css.tooltip} role="tooltip" aria-hidden="true">
      {target.getAttribute('data-tip')}
      {keys && <Keys keys={keys} />}
    </div>,
    document.body,
  );
}
