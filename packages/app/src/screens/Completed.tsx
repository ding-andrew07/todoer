import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { CircleCheck, Flame, Repeat } from 'lucide-react';
import { completionsByDay, locate, streaks } from '@todoer/core';
import type { HistoryEntry, State, Streak } from '@todoer/core';
import { useAppState, useSelect, useToday } from '../data/index.ts';
import { useSettings } from '../data/settings.ts';
import { isReminder } from '../features.ts';
import { toggleTask } from '../shell/actions.ts';
import { openSettings } from '../shell/dialogs.ts';
import { linkTo, openTask } from '../shell/router.ts';
import { Screen } from '../shell/Screen.tsx';
import { Button, Checkbox, cx, InlineMarkdown, plainText, ProjectIcon } from '../ui/index.ts';
import { ActivityGrid } from './ActivityGrid.tsx';
import { ByDay, clockTime } from './ByDay.tsx';
import css from './Completed.module.css';

export function Completed(): ReactNode {
  const today = useToday();
  const days = useSelect((state) => [...completionsByDay(state)]);
  const counts = useMemo(() => new Map(days.map(([day, entries]) => [day, entries.length])), [days]);
  const { weekStart } = useSettings();
  return (
    <Screen title="Completed">
      <Progress />
      {days.length > 0 && <ActivityGrid counts={counts} today={today} weekStart={weekStart} />}
      {days.length === 0 && <p className={css.empty}>Tasks you complete appear here.</p>}
      <ByDay days={days} row={(e) => <Row key={`${e.taskId} ${e.completedAt}`} entry={e} />} />
    </Screen>
  );
}

function Row({ entry }: { entry: HistoryEntry }): ReactNode {
  const state = useAppState();
  const live = state.tasks.get(entry.taskId);
  const task = live && !live.deleted ? live : undefined;
  // Occurrences of a repeating task are only a record; a finished task can be opened again.
  const finished = task !== undefined && task.completedAt === entry.completedAt;
  const project = projectOf(state, entry);
  const title = plainText(entry.title);
  return (
    <li className={css.row}>
      {finished
        ? <Checkbox checked label={`Reopen ${title}`} priority={task.priority} reminder={isReminder(task)} onChange={() => toggleTask(task)} />
        : task ? <Repeat size={16} className={css.mark} aria-label="Repeating" /> : <CircleCheck size={18} className={css.mark} aria-label="Deleted later" />}
      <div className={css.title}>
        {task
          ? <button type="button" className={css.open} onClick={() => openTask(task.id)}>{title}</button>
          : <InlineMarkdown text={entry.title} />}
      </div>
      {project && (
        <a className={css.project} {...linkTo({ name: 'project', id: project.id })}>
          <span>{project.name}</span><ProjectIcon project={project} size={14} />
        </a>
      )}
      <time className={css.time} dateTime={entry.completedAt}>{clockTime.format(new Date(entry.completedAt))}</time>
    </li>
  );
}

function projectOf(state: State, entry: HistoryEntry) {
  const task = state.tasks.get(entry.taskId);
  const project = state.projects.get(task && !task.deleted ? locate(state, task).projectId : entry.projectId);
  return project && !project.deleted ? project : undefined;
}

// ---------- Goals ----------

function Progress(): ReactNode {
  const { dailyGoal, weeklyGoal, weekStart } = useSettings();
  const { daily, weekly } = useSelect(
    (state, now) => streaks(state, now, { daily: dailyGoal, weekly: weeklyGoal, weekStart }), [dailyGoal, weeklyGoal, weekStart]);
  return (
    <section className={css.goals} aria-label="Goals">
      <GoalCard title="Today" streak={daily} unit="day" />
      <GoalCard title="This week" streak={weekly} unit="week" />
      <Button variant="quiet" className={css.edit} onClick={() => openSettings({ tab: 'goals' })}>Edit goals</Button>
    </section>
  );
}

function GoalCard({ title, streak, unit }: { title: string; streak: Streak; unit: 'day' | 'week' }): ReactNode {
  const { goal, done, current, best } = streak;
  const count = (n: number): string => `${n} ${unit}${n === 1 ? '' : 's'}`;
  return (
    <div className={css.card} role="group" aria-label={title}>
      <h2>{title}</h2>
      {goal === 0 ? <p><strong>{done}</strong> completed, no goal set</p> : (
        <>
          <p><strong>{done}</strong> of {goal} {goal === 1 ? 'task' : 'tasks'}</p>
          <div
            className={cx(css.meter, done >= goal && css.met)} role="progressbar" aria-label={`${title}: goal`}
            aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(done, goal)}
          >
            <div style={{ width: `${Math.min(100, (done / goal) * 100)}%` }} />
          </div>
          <p className={css.streak}>
            <Flame size={14} aria-hidden="true" />
            <span>Streak: {count(current)}</span>
            <span>Best: {count(best)}</span>
          </p>
        </>
      )}
    </div>
  );
}
