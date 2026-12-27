import type { KeyboardEvent, ReactNode } from 'react';
import { cx } from '../ui/index.ts';
import css from './Choice.module.css';

interface ChoiceProps<T extends string | number> {
  /** Name for screen readers. */
  label: string;
  options: readonly { value: T; label: string; icon?: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  /** Shows only the icons, with the labels as tooltips. */
  compact?: boolean;
  className?: string;
}

/** Pick one of a few. Arrow keys move between the options, as in any radio group. */
export function Choice<T extends string | number>({ label, options, value, onChange, compact = false, className }: ChoiceProps<T>): ReactNode {
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    const at = options.findIndex((o) => o.value === value);
    const next = (at + by + options.length) % options.length;
    onChange(options[next]!.value);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  const none = !options.some((o) => o.value === value);
  return (
    <div role="radiogroup" aria-label={label} className={cx(css.group, compact && css.compact, className)} onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={o.value === value} aria-label={o.label}
          tabIndex={o.value === value || (none && i === 0) ? 0 : -1} className={css.option}
          data-tip={compact ? o.label : undefined} onClick={() => onChange(o.value)}
        >
          {o.icon}
          {!compact && o.label}
        </button>
      ))}
    </div>
  );
}
