import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Check, ChevronRight } from 'lucide-react';
import { cx } from './cx.ts';
import { useFloating } from './floating.ts';
import type { Anchor } from './floating.ts';
import { Keys } from './Keys.tsx';
import { Layer } from './layers.tsx';
import { Backdrop } from './Popover.tsx';
import type { Align, Side } from './position.ts';
import { tip } from './tooltip-props.ts';
import css from './Menu.module.css';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  /** Hint at the right, as given by keysFor(). */
  shortcut?: string;
  /** Faint text at the right, such as the weekday a date falls on. */
  hint?: string;
  /** A single character that picks the item while the menu is open. */
  accessKey?: string;
  /** Shows a check mark; the item is then announced as a choice. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface Submenu {
  kind: 'submenu';
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  items: MenuEntry[];
}

/** A line of icon buttons under a small heading, as for dates and priorities. */
export interface MenuRow {
  kind: 'row';
  label: string;
  items: (Pick<MenuItem, 'label' | 'accessKey' | 'shortcut' | 'checked' | 'onSelect'> & { icon: ReactNode })[];
}

export type MenuEntry = MenuItem | Submenu | MenuRow | { kind: 'divider' } | { kind: 'heading'; label: string };

export interface MenuProps {
  /** An element, or a point for a right-click menu. */
  anchor: Anchor;
  items: MenuEntry[];
  onClose: () => void;
  label: string;
  side?: Side;
  align?: Align;
}

/** A menu that closes when something is picked. For most uses openMenu() is simpler. */
export function Menu({ anchor, items, onClose, label, side = 'bottom', align = 'start' }: MenuProps): ReactNode {
  return (
    <MenuPanel
      anchor={anchor} items={items} label={label} side={side} align={align} gap={anchor instanceof Element ? 4 : 0}
      onClose={onClose} onDone={onClose} root
    />
  );
}

interface PanelProps extends Required<Omit<MenuProps, 'onClose'>> {
  gap: number;
  /** Closes this panel only. */
  onClose: () => void;
  /** Closes the whole menu. */
  onDone: () => void;
  root?: boolean;
  /** Opened with the keyboard. */
  focusFirst?: boolean;
}

const ITEM = '[data-menu-item]:not(:disabled)';

function MenuPanel({ anchor, items, label, side, align, gap, onClose, onDone, root = false, focusFirst = false }: PanelProps): ReactNode {
  const panel = useRef<HTMLDivElement>(null);
  const [openSub, setOpenSub] = useState<{ index: number; anchor: Element; byKey: boolean } | null>(null);
  const hover = useRef<ReturnType<typeof setTimeout>>(undefined);
  const typed = useRef({ text: '', at: 0 });
  useFloating(panel, anchor, { side, align, gap });
  useEffect(() => () => clearTimeout(hover.current), []);
  useLayoutEffect(() => {
    if (focusFirst) panel.current?.querySelector<HTMLElement>(ITEM)?.focus();
  }, [focusFirst]);

  const pick = (item: Pick<MenuItem, 'onSelect'>): void => {
    onDone();
    item.onSelect();
  };

  const buttons = (): HTMLElement[] => [...(panel.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])];
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const all = buttons();
    const current = document.activeElement as HTMLElement;
    const at = all.indexOf(current);
    const row = (e: HTMLElement | undefined): string | undefined => e?.dataset.row;
    const inRow = row(current) !== undefined;
    // Up and down treat a row of icons as one line.
    const step = (by: 1 | -1): void => {
      if (all.length === 0) return;
      let next = at < 0 ? (by === 1 ? 0 : all.length - 1) : at;
      if (at >= 0) {
        do next = (next + by + all.length) % all.length;
        while (next !== at && inRow && row(all[next]) === row(current));
        const line = row(all[next]);
        if (line !== undefined) next = all.findIndex((e) => row(e) === line);
      }
      all[next]?.focus();
    };
    const sideways = (by: 1 | -1): void => {
      if (inRow) {
        const next = all[at + by];
        if (row(next) === row(current)) next?.focus();
      } else if (by === 1 && current.getAttribute('aria-haspopup')) current.click();
      else if (by === -1 && !root) onClose();
    };
    switch (event.key) {
      case 'ArrowDown': step(1); break;
      case 'ArrowUp': step(-1); break;
      case 'ArrowRight': sideways(1); break;
      case 'ArrowLeft': sideways(-1); break;
      case 'Home': all[0]?.focus(); break;
      case 'End': all.at(-1)?.focus(); break;
      case 'Tab': onDone(); break;
      default: {
        if (event.key.length !== 1 || event.key === ' ') return;
        const key = event.key.toLowerCase();
        const direct = all.find((e) => e.dataset.key === key);
        if (direct) {
          direct.click();
          break;
        }
        // Typing jumps to the next item that starts with it.
        const fresh = event.timeStamp - typed.current.at > 700;
        typed.current = { text: fresh ? key : typed.current.text + key, at: event.timeStamp };
        const from = all.slice(at + (fresh ? 1 : 0)).concat(all);
        from.find((e) => e.dataset.label?.toLowerCase().startsWith(typed.current.text))?.focus();
      }
    }
    event.preventDefault();
  };

  const openSubmenu = (index: number, element: Element, byKey: boolean): void => {
    clearTimeout(hover.current);
    setOpenSub({ index, anchor: element, byKey });
  };
  /** Moving the mouse to another item closes the open submenu, but not at once: the way there may cross other items. */
  const onHover = (index: number, element: HTMLElement, isSubmenu: boolean): void => {
    clearTimeout(hover.current);
    if (openSub?.index === index) return;
    if (!openSub) element.focus({ preventScroll: true });
    if (!isSubmenu && !openSub) return;
    hover.current = setTimeout(() => {
      element.focus({ preventScroll: true });
      setOpenSub(isSubmenu ? { index, anchor: element, byKey: false } : null);
    }, openSub ? 250 : 120);
  };

  const sub = openSub && items[openSub.index];
  return (
    <Layer onEscape={onClose} panel={panel}>
      {root && <Backdrop onClose={onDone} />}
      <div
        ref={panel} role="menu" aria-label={label} tabIndex={-1} className={css.menu}
        onKeyDown={onKeyDown}
      >
        {items.map((entry, index) => (
          <Entry
            key={index} entry={entry} index={index} expanded={openSub?.index === index}
            onPick={pick} onHover={onHover} onOpenSubmenu={openSubmenu}
          />
        ))}
      </div>
      {sub && 'kind' in sub && sub.kind === 'submenu' && (
        <MenuPanel
          key={openSub.index} anchor={openSub.anchor} items={sub.items} label={sub.label}
          side="right" align="start" gap={2} focusFirst={openSub.byKey}
          onClose={() => {
            (openSub.anchor as HTMLElement).focus();
            setOpenSub(null);
          }}
          onDone={onDone}
        />
      )}
    </Layer>
  );
}

interface EntryProps {
  entry: MenuEntry;
  index: number;
  expanded: boolean;
  onPick: (item: Pick<MenuItem, 'onSelect'>) => void;
  onHover: (index: number, element: HTMLElement, isSubmenu: boolean) => void;
  onOpenSubmenu: (index: number, element: Element, byKey: boolean) => void;
}

function Entry({ entry, index, expanded, onPick, onHover, onOpenSubmenu }: EntryProps): ReactNode {
  const headingId = useId();
  if (!('kind' in entry)) {
    const { label, icon, shortcut, hint, accessKey, checked, danger, disabled } = entry;
    return (
      <button
        type="button" tabIndex={-1} disabled={disabled} className={cx(css.item, danger && css.danger)}
        role={checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={checked} aria-label={label}
        data-menu-item="" data-label={label} data-key={accessKey?.toLowerCase()}
        onClick={() => onPick(entry)} onPointerMove={(e) => onHover(index, e.currentTarget, false)}
      >
        <span className={css.itemIcon}>{icon}</span>
        <span className={css.itemLabel}>{label}</span>
        {hint && <span className={css.hint}>{hint}</span>}
        {checked && <Check size={16} />}
        {shortcut && <Keys keys={shortcut} />}
      </button>
    );
  }
  switch (entry.kind) {
    case 'divider': return <div role="separator" className={css.divider} />;
    case 'heading': return <div className={css.heading}>{entry.label}</div>;
    case 'submenu':
      return (
        <button
          type="button" tabIndex={-1} role="menuitem" aria-haspopup="menu" aria-expanded={expanded}
          disabled={entry.disabled} className={css.item} data-menu-item="" data-label={entry.label}
          onClick={(e) => onOpenSubmenu(index, e.currentTarget, e.detail === 0)}
          onPointerMove={(e) => onHover(index, e.currentTarget, true)}
        >
          <span className={css.itemIcon}>{entry.icon}</span>
          <span className={css.itemLabel}>{entry.label}</span>
          <ChevronRight size={16} className={css.arrow} />
        </button>
      );
    case 'row':
      return (
        <div role="group" aria-labelledby={headingId}>
          <div id={headingId} className={css.heading}>{entry.label}</div>
          <div className={css.row}>
            {entry.items.map((item) => (
              <button
                key={item.label} type="button" tabIndex={-1} aria-label={item.label} className={css.rowItem}
                role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
                data-menu-item="" data-row={index} data-label={item.label} data-key={item.accessKey?.toLowerCase()}
                onClick={() => onPick(item)} onPointerMove={(e) => onHover(index, e.currentTarget, false)}
                {...tip(item.label, item.shortcut)}
              >
                {item.icon}
              </button>
            ))}
          </div>
        </div>
      );
  }
}

// ---------- Opening a menu from anywhere ----------

type OpenMenu = Omit<MenuProps, 'onClose'>;
let shown: { id: number; menu: OpenMenu } | null = null;
let count = 0;
const listeners = new Set<() => void>();

function show(next: typeof shown): void {
  shown = next;
  for (const listener of [...listeners]) listener();
}

/** Opens a menu, replacing the one that is open. Rows of a list need no menu state of their own. */
export function openMenu(menu: OpenMenu): void {
  show({ id: ++count, menu });
}

/** For onContextMenu: opens at the mouse, or at the element when the menu key was used. */
export function openContextMenu(event: MouseEvent, label: string, items: MenuEntry[]): void {
  event.preventDefault();
  // Mouse and touch say what they are; the menu key does not.
  const byKey = event.nativeEvent.button !== 2 && !(event.nativeEvent as PointerEvent).pointerType;
  openMenu({ anchor: byKey ? event.currentTarget : { x: event.clientX, y: event.clientY }, items, label });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Rendered once, by the shell. */
export function MenuHost(): ReactNode {
  const current = useSyncExternalStore(subscribe, () => shown);
  if (!current) return null;
  return <Menu key={current.id} {...current.menu} onClose={() => { if (shown === current) show(null); }} />;
}
