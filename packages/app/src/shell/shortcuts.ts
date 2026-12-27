import { useEffect, useRef } from 'react';
import { setShortcutHandler, topLayerId, useLayerId } from '../ui/layers.tsx';
import { SHORTCUT_IDS, shortcutEntry } from './shortcut-catalog.ts';
import type { ShortcutId } from './shortcut-catalog.ts';

export type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** The key as written in the catalog, whatever the keyboard layout or Caps Lock. */
function keyName(press: KeyPress): string {
  const key = press.key.toLowerCase();
  // Alt changes the character on a Mac, and other alphabets have no "q": use the key's position then.
  const letter = /^Key([A-Z])$/.exec(press.code)?.[1]?.toLowerCase();
  return letter && key.length === 1 && !/[a-z]/.test(key) && !/[!-~]/.test(key) ? letter : key;
}

export function matchesChord(chord: string, press: KeyPress): boolean {
  const parts = chord.split('+');
  const wanted = parts.pop()!;
  const key = keyName(press);
  if (key !== wanted) return false;
  if ((press.ctrlKey || press.metaKey) !== parts.includes('mod') || press.altKey !== parts.includes('alt')) return false;
  // Which symbols need Shift depends on the layout: "?" is just "?".
  const symbol = wanted.length === 1 && !/[a-z0-9]/.test(wanted);
  return symbol || press.shiftKey === parts.includes('shift');
}

/** Whether a press starts, finishes or misses a shortcut, given the first key of a pair pressed before it. */
export function matchKeys(keys: string, press: KeyPress, before: string | null): 'done' | 'started' | null {
  const [first, second] = keys.split(' ') as [string, string?];
  if (second !== undefined) {
    if (before === first && matchesChord(second, press)) return 'done';
    return before === null && matchesChord(first, press) ? 'started' : null;
  }
  return before === null && matchesChord(first, press) ? 'done' : null;
}

interface Binding {
  id: ShortcutId;
  layer: number;
  everywhere: boolean;
  handler: ShortcutHandler;
}

/** Return false to say "not for me now": the next component, or the browser, then gets the key. */
export type ShortcutHandler = (event: KeyboardEvent) => void | boolean;

let bindings: Binding[] = [];
let before: { chord: string; timer: ReturnType<typeof setTimeout> } | null = null;

const PAIR_TIMEOUT = 1200;
const NO_TEXT = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image']);

export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !NO_TEXT.has(target.type);
}

/** Enter on a focused button or link presses it, and must not also open a task. */
function pressesControl(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && event.target instanceof Element
    && event.target.closest('button, a[href], summary, input, [role="button"]') !== null;
}

function onKey(event: KeyboardEvent): void {
  if (isTyping(event.target) || pressesControl(event) || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
  const waiting = before?.chord ?? null;
  if (before) clearTimeout(before.timer);
  before = null;

  // A key that does not complete a pair counts as a fresh one.
  if (waiting !== null && press(event, waiting)) return;
  press(event, null);
}

function press(event: KeyboardEvent, waiting: string | null): boolean {
  const top = topLayerId();
  for (const id of SHORTCUT_IDS) {
    const entry = shortcutEntry(id);
    if (event.repeat && !entry.repeat) continue;
    for (const keys of entry.keys) {
      const match = matchKeys(keys, event, waiting);
      if (match === null) continue;
      // The component that appeared last comes first.
      const able = bindings.filter((b) => b.id === id && (b.everywhere || b.layer === top)).reverse();
      if (able.length === 0) continue;
      if (match === 'started') {
        const chord = keys.split(' ')[0]!;
        before = { chord, timer: setTimeout(() => { before = null; }, PAIR_TIMEOUT) };
        event.preventDefault();
        return true;
      }
      for (const { handler } of able) {
        if (handler(event) === false) continue;
        event.preventDefault();
        return true;
      }
    }
  }
  return false;
}

interface Options {
  /** Off without unmounting. */
  enabled?: boolean;
  /**
   * Also works while a dialog or menu is open above the component. Normally a shortcut only works
   * when its component is in the topmost layer.
   */
  everywhere?: boolean;
}

/** Runs the handler when the shortcut is pressed, except while typing in a field. */
export function useShortcut(id: ShortcutId, handler: ShortcutHandler, { enabled = true, everywhere = false }: Options = {}): void {
  const layer = useLayerId();
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const binding: Binding = { id, layer, everywhere, handler: (event) => latest.current(event) };
    if (bindings.length === 0) setShortcutHandler(onKey);
    bindings = [...bindings, binding];
    return () => {
      bindings = bindings.filter((b) => b !== binding);
    };
  }, [id, layer, enabled, everywhere]);
}
