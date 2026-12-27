import type { ReactNode } from 'react';
import { cx } from '../ui/index.ts';
import css from './screens.module.css';

interface GroupHeadingProps {
  title: string;
  count?: number;
  tone?: 'overdue' | 'reminder';
  icon?: ReactNode;
  /** Buttons for the whole group. */
  children?: ReactNode;
}

/** Heading of a group of tasks that is not a section. */
export function GroupHeading({ title, count = 0, tone, icon, children }: GroupHeadingProps): ReactNode {
  return (
    <header className={css.groupHeading}>
      <h2 className={cx(tone && css[tone])}>
        {icon}
        {title}
        {count > 0 && <span className={css.count}><span className="visually-hidden">, tasks: </span>{count}</span>}
      </h2>
      {children && <div className={css.groupActions}>{children}</div>}
    </header>
  );
}
