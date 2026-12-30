import type { ReactNode } from 'react';
import type { Task } from '@todoer/core';
import { FoldList } from '../tasks/FoldAll.tsx';
import { cx } from '../ui/index.ts';
import css from './screens.module.css';

interface GroupHeadingProps {
  /** Also the label of the TaskList below it. */
  title: string;
  tasks: readonly Task[];
  /** Left out: the number of tasks. */
  count?: number;
  tone?: 'overdue' | 'reminder';
  icon?: ReactNode;
  /** Buttons for the whole group. */
  children?: ReactNode;
}

/** Heading of a group of tasks that is not a section. */
export function GroupHeading({ title, tasks, count = tasks.length, tone, icon, children }: GroupHeadingProps): ReactNode {
  return (
    <header className={css.groupHeading}>
      <h2 className={cx(tone && css[tone])}>
        {icon}
        {title}
        {count > 0 && <span className={css.count}><span className="visually-hidden">, tasks: </span>{count}</span>}
      </h2>
      <FoldList tasks={tasks} label={title} />
      {children && <div className={css.groupActions}>{children}</div>}
    </header>
  );
}
