import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx.ts';
import css from './Button.module.css';
import { tip } from './tooltip-props.ts';

interface ButtonProps extends ComponentProps<'button'> {
  /** primary: the one main action. quiet: no background until hovered. */
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
  icon?: ReactNode;
}

export function Button({ variant = 'secondary', icon, className, children, ...rest }: ButtonProps): ReactNode {
  return (
    <button type="button" className={cx(css.button, css[variant], className)} {...rest}>
      {icon}
      {children}
    </button>
  );
}

interface IconButtonProps extends Omit<ComponentProps<'button'>, 'aria-label'> {
  /** Read out by screen readers and shown as the tooltip. */
  label: string;
  /** Shown in the tooltip, as given by keysFor(). */
  shortcut?: string;
  /** Edge length in px; touch screens always get at least 44. */
  size?: number;
}

export function IconButton({ label, shortcut, size = 28, className, style, children, ...rest }: IconButtonProps): ReactNode {
  return (
    <button
      type="button"
      aria-label={label}
      className={cx(css.icon, className)}
      style={{ width: size, height: size, ...style }}
      {...tip(label, shortcut)}
      {...rest}
    >
      {children}
    </button>
  );
}
