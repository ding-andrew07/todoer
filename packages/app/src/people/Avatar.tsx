import type { ReactNode } from 'react';
import type { Priority } from '@todoer/core';
import { cx, plainText } from '../ui/index.ts';
import css from './people.module.css';

/** The first letters of the first and last word of a name. */
export function initials(name: string): string {
  const words = plainText(name).split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  const letter = (word: string | undefined): string => /[\p{L}\p{N}]/u.exec(word ?? '')?.[0]?.toUpperCase() ?? '';
  return letter(words[0]) + (words.length > 1 ? letter(words.at(-1)) : '') || '?';
}

/** Stands where tasks have their checkbox, as people are never finished. */
export function Avatar({ name, priority, size = 26, className }: {
  name: string; priority: Priority; size?: number; className?: string;
}): ReactNode {
  return (
    <span
      className={cx(css.avatar, className)} aria-hidden="true" data-avatar=""
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42), '--priority': `var(--p${priority})` }}
    >
      {initials(name)}
    </span>
  );
}
