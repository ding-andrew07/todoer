import type { ReactNode } from 'react';
import { Check, Pin } from 'lucide-react';
import type { Priority } from '@todoer/core';
import { cx } from './cx.ts';
import css from './Checkbox.module.css';

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** What it completes, for screen readers. */
  label: string;
  priority?: Priority;
  size?: number;
  /** Tasks kept as reminders have a pin on a rounded square instead of a ring. */
  reminder?: boolean;
  disabled?: boolean;
  className?: string;
}

/** The time of the latest click on any checkbox. */
let clicked = -Infinity;
const DOUBLE_CLICK_MS = 350;

/** The task checkbox. Its click does not reach the row around it. */
export function Checkbox({ checked, onChange, label, priority = 4, size = 18, reminder = false, disabled, className }: CheckboxProps): ReactNode {
  return (
    <button
      type="button" role="checkbox" aria-checked={checked} aria-label={label} aria-description={reminder ? 'Reminder' : undefined} disabled={disabled}
      className={cx(css.checkbox, reminder && css.reminder, className)}
      style={{ width: size, height: size, '--priority': reminder && priority === 4 ? 'var(--reminder)' : `var(--p${priority})`, '--tint': priority === 4 ? '0%' : '12%' }}
      onClick={(event) => {
        event.stopPropagation();
        // A double click would also finish the next occurrence, or the task that moved up under the mouse.
        const twice = event.detail > 1 && performance.now() - clicked < DOUBLE_CLICK_MS;
        clicked = performance.now();
        if (!twice) onChange(!checked);
      }}
    >
      {reminder && <Pin size={Math.round(size * 0.72)} strokeWidth={2.25} aria-hidden="true" className={css.pin} />}
      <Check size={Math.round(size * 0.7)} strokeWidth={3} aria-hidden="true" />
    </button>
  );
}
