import type { ReactNode } from 'react';
import css from './Segmented.module.css';

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string; icon?: ReactNode }[];
}

/** A few choices side by side, one of them on. Radio buttons underneath, so the arrow keys work. */
export function Segmented<T extends string>({ label, value, onChange, options }: SegmentedProps<T>): ReactNode {
  return (
    <div role="radiogroup" aria-label={label} className={css.group}>
      {options.map((option) => (
        <label key={option.value} className={css.option}>
          <input
            type="radio" name={label} className="visually-hidden" checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.icon}
          {option.label}
        </label>
      ))}
    </div>
  );
}
