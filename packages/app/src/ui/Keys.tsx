import { Fragment } from 'react';
import type { ReactNode } from 'react';
import css from './Keys.module.css';

/** Shows a shortcut such as "Ctrl K" or "G then H". */
export function Keys({ keys }: { keys: string }): ReactNode {
  return (
    <span className={css.keys}>
      {keys.split(' ').map((part, i) => (
        <Fragment key={i}>{part === 'then' || part === 'or' ? part : <kbd>{part}</kbd>}</Fragment>
      ))}
    </span>
  );
}
