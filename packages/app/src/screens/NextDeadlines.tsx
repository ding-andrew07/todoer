import type { ReactNode } from 'react';
import { ChevronDown, Target } from 'lucide-react';
import { nextDeadlines } from '@todoer/core';
import { useSelect } from '../data/index.ts';
import { DEADLINE_COUNTS, updateSettings, useSettings } from '../data/settings.ts';
import type { DeadlineCount } from '../data/settings.ts';
import { TaskList } from '../tasks/TaskList.tsx';
import { Button, openMenu } from '../ui/index.ts';
import { GroupHeading } from './GroupHeading.tsx';
import css from './screens.module.css';

const countText = (count: DeadlineCount): string => (count === 'all' ? 'Show all' : `Show ${count}`);

/** The tasks on Home whose deadlines come next. They can also be in another group there. It is a look ahead: they are completed elsewhere. */
export function NextDeadlines(): ReactNode {
  const { homeDeadlines: count } = useSettings();
  const { total, tasks } = useSelect((state, now) => {
    const all = nextDeadlines(state, now);
    return { total: all.length, tasks: count === 'all' ? all : all.slice(0, count) };
  }, [count]);
  const choose = (anchor: Element): void => openMenu({
    anchor, align: 'end', label: 'Number of tasks in Upcoming',
    items: DEADLINE_COUNTS.map((n) => ({
      label: countText(n), checked: n === count, onSelect: () => updateSettings({ homeDeadlines: n }),
    })),
  });

  return (
    <section aria-label="Upcoming">
      <GroupHeading title="Upcoming" tasks={tasks} count={total}>
        {total > 0 && (
          <Button variant="quiet" aria-haspopup="menu" onClick={(event) => choose(event.currentTarget)}>
            {countText(count)} <ChevronDown size={14} aria-hidden="true" />
          </Button>
        )}
      </GroupHeading>
      {total === 0 && (
        <p className={css.hint}><Target size={14} aria-hidden="true" /> Tasks with a deadline show here, the closest first.</p>
      )}
      <TaskList tasks={tasks} options={{ label: 'Upcoming', showProject: true, lookOnly: true }} />
    </section>
  );
}
