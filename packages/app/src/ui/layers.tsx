/**
 * Everything that opens above the page (dialogs, popovers, menus) is a layer. This file decides
 * which one is on top, and gives the top one Escape, the Tab key and the keyboard shortcuts.
 */
import { createContext, use, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject, SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { onBack } from './back.ts';

interface Layer {
  id: number;
  element: HTMLElement;
  onEscape: () => void;
  trapFocus: boolean;
  returnTo: Element[];
}

const PAGE = 0;
let nextId = PAGE + 1;
let open: Layer[] = [];

const LayerContext = createContext<number>(PAGE);

/** The layer a component is in; 0 for the page itself. */
export const useLayerId = (): number => use(LayerContext);
export const topLayerId = (): number => open.at(-1)?.id ?? PAGE;

/** Elements to give focus back to, best first. A menu item may be gone by then, but not the button that opened the menu. */
function focusCandidates(): Element[] {
  const active = document.activeElement;
  const from = open.findLast((l) => active !== null && l.element.contains(active));
  return [...(active && active !== document.body ? [active] : []), ...(from?.returnTo ?? [])];
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]';

function focusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((e) => e.tabIndex >= 0 && e.getClientRects().length > 0);
}

type KeyHandler = (event: KeyboardEvent) => void;
let shortcuts: KeyHandler | null = null;

/** Sets who gets the keys that neither a component nor the top layer used. */
export function setShortcutHandler(handler: KeyHandler | null): void {
  shortcuts = handler;
}

function dispatchKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return;
  const top = open.at(-1);
  if (top && event.key === 'Escape') {
    event.preventDefault();
    top.onEscape();
  } else if (top?.trapFocus && event.key === 'Tab') {
    const items = focusable(top.element);
    const active = document.activeElement;
    const at = items.indexOf(active as HTMLElement);
    const edge = event.shiftKey ? at <= 0 : at === items.length - 1;
    if (!top.element.contains(active) || edge || items.length === 0) {
      event.preventDefault();
      (items.at(event.shiftKey ? -1 : 0) ?? top.element).focus();
    }
  } else {
    shortcuts?.(event);
  }
}

if (typeof document !== 'undefined') document.addEventListener('keydown', dispatchKey);

const stop = (event: SyntheticEvent): void => event.stopPropagation();
/** Stopping also keeps the event from the listener on the document, so pass it on directly. */
const passKey = (event: ReactKeyboardEvent): void => {
  event.stopPropagation();
  dispatchKey(event.nativeEvent);
};

interface LayerProps {
  children: ReactNode;
  onEscape: () => void;
  /** The element that gets focus first and that Tab stays inside. */
  panel: RefObject<HTMLElement | null>;
  /** False leaves focus where it is, as for suggestions under a text field. Tab is then not trapped either. */
  takeFocus?: boolean;
  /** It has an address of its own, so the back button closes it without help. */
  hasAddress?: boolean;
}

/** Renders its children above the page. The building block of Dialog, Popover and Menu. */
export function Layer({ children, onEscape, panel, takeFocus = true, hasAddress = false }: LayerProps): ReactNode {
  // Taken while rendering: parents render before children, so ids follow nesting and opening order.
  const [id] = useState(() => nextId++);
  const [returnTo] = useState(focusCandidates);
  const holder = useRef<HTMLDivElement>(null);
  const escape = useRef(onEscape);
  useEffect(() => {
    escape.current = onEscape;
  });

  useLayoutEffect(() => {
    const element = holder.current!;
    const layer: Layer = { id, element, onEscape: () => escape.current(), trapFocus: takeFocus, returnTo };
    open = [...open, layer].sort((a, b) => a.id - b.id);

    if (takeFocus && !element.contains(document.activeElement)) {
      const first = element.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current;
      first?.focus({ preventScroll: true });
    }
    return () => {
      open = open.filter((l) => l !== layer);
      const active = document.activeElement;
      if (!takeFocus || (active && active !== document.body && !element.contains(active))) return;
      returnTo.find((e): e is HTMLElement => e instanceof HTMLElement && e.isConnected && !element.contains(e))
        ?.focus({ preventScroll: true });
    };
  }, [id, panel, returnTo, takeFocus]);

  useEffect(() => (takeFocus && !hasAddress ? onBack(() => escape.current()) : undefined), [takeFocus, hasAddress]);

  // React bubbles events through portals, so without this a click in a row's menu would also click the row.
  return createPortal(
    <LayerContext value={id}>
      <div
        ref={holder}
        onClick={stop} onDoubleClick={stop} onContextMenu={stop} onMouseDown={stop} onPointerDown={stop}
        onKeyDown={passKey} onKeyUp={stop} onFocus={stop} onBlur={stop} onDragStart={stop} onSubmit={stop}
      >
        {children}
      </div>
    </LayerContext>,
    document.body,
  );
}
