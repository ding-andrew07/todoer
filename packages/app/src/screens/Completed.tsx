import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleCheck, Flame, Repeat } from 'lucide-react';
import { addDays, completionsByDay, locate, streaks } from '@todoer/core';
import type { HistoryEntry, ISODate, State, Streak } from '@todoer/core';
import { useAppState, useSelect, useToday } from '../data/index.ts';
import { useSettings } from '../data/settings.ts';
import { isReminder } from '../features.ts';
import { toggleTask } from '../shell/actions.ts';
import { openSettings } from '../shell/dialogs.ts';
import { linkTo, openTask } from '../shell/router.ts';
import { Screen } from '../shell/Screen.tsx';
import { Button, Checkbox, cx, InlineMarkdown, plainText, ProjectIcon } from '../ui/index.ts';
import { ActivityGrid } from './ActivityGrid.tsx';
import css from './Completed.module.css';

/** Rows added to the page at a time, so a long history opens at once. */
const PAGE = 100;

const timeFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const thisYear = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const otherYear = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

function dayTitle(day: ISODate, today: ISODate): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const text = (day.slice(0, 4) === today.slice(0, 4) ? thisYear : otherYear).format(new Date(year, month - 1, date));
  if (day === today) return `Today, ${text}`;
  return day === addDays(today, -1) ? `Yesterday, ${text}` : text;
}

export function Completed(): ReactNode {
  const today = useToday();
  const days = useSelect((state) => [...completionsByDay(state)]);
  const counts = useMemo(() => new Map(days.map(([day, entries]) => [day, entries.length])), [days]);
  const { weekStart } = useSettings();
  const [limit, setLimit] = useState(PAGE);

  const shown: { day: ISODate; total: number; entries: HistoryEntry[] }[] = [];
  let left = limit;
  for (const [day, entries] of days) {
    if (left <= 0) break;
    shown.push({ day, total: entries.length, entries: entries.slice(0, left) });
    left -= entries.length;
  }
  const more = days.reduce((sum, [, entries]) => sum + entries.length, 0) > limit;

  return (
    <Screen title="Completed">
      <Progress />
      {days.length > 0 && <ActivityGrid counts={counts} today={today} weekStart={weekStart} />}
      {days.length === 0 && <p className={css.empty}>Tasks you complete appear here.</p>}
      {shown.map(({ day, total, entries }) => (
        <section key={day} className={css.day} aria-label={dayTitle(day, today)}>
          <h2>{dayTitle(day, today)} <span className={css.count}>{total}</span></h2>
          <ul>{entries.map((e) => <Row key={`${e.taskId} ${e.completedAt}`} entry={e} />)}</ul>
        </section>
      ))}
      {more && <More key={limit} onMore={() => setLimit(limit + PAGE)} />}
    </Screen>
  );
}

/** Loads the next rows when it scrolls into view. */
function More({ onMore }: { onMore: () => void }): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  const load = useRef(onMore);
  useEffect(() => {
    load.current = onMore;
  });
  useEffect(() => {
    const observer = new IntersectionObserver(([seen]) => {
      if (seen?.isIntersecting) load.current();
    });
    observer.observe(button.current!);
    return () => observer.disconnect();
  }, []);
  return <Button ref={button} variant="quiet" className={css.more} onClick={onMore}>Show more</Button>;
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
      <time className={css.time} dateTime={entry.completedAt}>{timeFormat.format(new Date(entry.completedAt))}</time>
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
