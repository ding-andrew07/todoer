import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from './Button.tsx';
import css from './Toast.module.css';

export interface ToastOptions {
  message: string;
  action?: { label: string; onSelect: () => void };
  /** Milliseconds; the clock stands still while the mouse or focus is on the toast. */
  duration?: number;
  /** A toast with the same key replaces the earlier one. */
  key?: string;
}

interface Shown extends ToastOptions {
  id: number;
}

const MAX = 3;
let toasts: Shown[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function update(next: Shown[]): void {
  toasts = next;
  for (const listener of [...listeners]) listener();
}

/** Shows a message at the bottom right. Returns a function that removes it. */
export function showToast(options: ToastOptions): () => void {
  const toast = { ...options, id: nextId++ };
  const others = toasts.filter((t) => options.key === undefined || t.key !== options.key);
  update([...others, toast].slice(-MAX));
  return () => update(toasts.filter((t) => t !== toast));
}

/** Whether a message, and with it an Undo, is on screen. */
export const hasToast = (): boolean => toasts.length > 0;

export function dismissToast(key: string): void {
  if (toasts.some((t) => t.key === key)) update(toasts.filter((t) => t.key !== key));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Rendered once, by the shell. */
export function ToastHost(): ReactNode {
  const list = useSyncExternalStore(subscribe, () => toasts);
  return (
    <div className={css.host} role="status" aria-label="Notifications">
      {list.map((toast) => <ToastItem key={toast.id} toast={toast} />)}
    </div>
  );
}

function ToastItem({ toast }: { toast: Shown }): ReactNode {
  const { message, action, duration = 10_000 } = toast;
  const [held, setHeld] = useState(false);
  const left = useRef(duration);
  const close = (): void => update(toasts.filter((t) => t !== toast));

  useEffect(() => {
    if (held) return;
    const since = Date.now();
    const timer = setTimeout(() => update(toasts.filter((t) => t !== toast)), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(1000, left.current - (Date.now() - since));
    };
  }, [held, toast]);

  return (
    <div
      className={css.toast}
      onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}
    >
      <span className={css.message}>{message}</span>
      {action && (
        <button type="button" className={css.action} onClick={() => { close(); action.onSelect(); }}>{action.label}</button>
      )}
      <IconButton label="Close" onClick={close} className={css.close}><X size={16} /></IconButton>
    </div>
  );
}
