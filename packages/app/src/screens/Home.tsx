import type { ReactNode } from 'react';
import { Pin, Plus, Sun } from 'lucide-react';
import { homeView } from '@todoer/core';
import type { Task } from '@todoer/core';
import { useSelect, useToday } from '../data/index.ts';
import { REMINDERS } from '../features.ts';
import { openQuickAdd } from '../shell/dialogs.ts';
import { Screen } from '../shell/Screen.tsx';
import { TaskList } from '../tasks/TaskList.tsx';
import { Button, useIsPhone } from '../ui/index.ts';
import { allDay, dayTitle } from './calendar/dates.ts';
import { EmptyState } from './EmptyState.tsx';
import { GroupHeading } from './GroupHeading.tsx';
import { MissedTasks } from './MissedTasks.tsx';
import { NextDeadlines } from './NextDeadlines.tsx';
import { ReachOut } from './ReachOut.tsx';
import css from './screens.module.css';

export function Home(): ReactNode {
  const { today, missed, reminders } = useSelect(homeView);
  const date = useToday();
  return (
    <Screen title="Home">
      <p className={css.subtitle}>{dayTitle(date)}</p>
      <div className={css.home}>
        <section aria-label="Due today">
          <GroupHeading title="Due today" tasks={today} />
          {today.length === 0 && (missed.length > 0
            ? <p className={css.hint}>Nothing is due today. A few things from earlier are waiting below.</p>
            : (
              <EmptyState icon={<Sun size={40} strokeWidth={1.5} />} title="Nothing due today">
                Enjoy the free time, or add something you want to get done.
              </EmptyState>
            ))}
          <TaskList tasks={today} options={{ label: 'Due today', showProject: true, drag: 'home', addTo: () => ({ due: allDay(date) }) }} />
        </section>

        {missed.length > 0 && <MissedTasks tasks={missed} drag="home" />}

        <ReachOut />

        <NextDeadlines />

        {REMINDERS && <Reminders tasks={reminders} />}
      </div>
    </Screen>
  );
}

function Reminders({ tasks }: { tasks: readonly Task[] }): ReactNode {
  const phone = useIsPhone();
  return (
    <section aria-label="Reminders">
      <GroupHeading title="Reminders" tasks={tasks} tone="reminder" icon={<Pin size={15} aria-hidden="true" />}>
        {phone && (
          <Button variant="quiet" icon={<Plus size={16} />} onClick={() => openQuickAdd({ reminder: true })}>Add reminder</Button>
        )}
      </GroupHeading>
      {tasks.length === 0 && (
        <p className={css.hint}>
          <Pin size={14} aria-hidden="true" /> Tasks you keep as reminders stay here until they are done. They have no date, but can have a deadline.
        </p>
      )}
      <TaskList
        tasks={tasks}
        options={{ label: 'Reminders', showProject: true, drag: 'reminders', addLabel: 'Add reminder', addTo: () => ({ reminder: true }) }}
      />
    </section>
  );
}
