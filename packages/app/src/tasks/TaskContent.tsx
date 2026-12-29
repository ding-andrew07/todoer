import type { ReactNode } from 'react';
import { AlarmClock, BellRing, Calendar, ChevronRight, History, ListTree, Repeat, Target, UserRound } from 'lucide-react';
import type { ISODate, Project, Task } from '@todoer/core';
import { useNow } from '../data/index.ts';
import { isReminder } from '../features.ts';
import { dateTone } from '../quickadd/when.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import { cx, InlineMarkdown, ProjectIcon, tip } from '../ui/index.ts';
import css from './TaskContent.module.css';
import { deadlinePassed, deadlineText, dueText } from './task-dates.ts';

interface TaskContentProps {
  task: Task;
  today: ISODate;
  done: number;
  total: number;
  /** Shown at the right, for lists across projects. */
  project?: Project;
  /** The person a next step is for, in lists that do not show it below them. */
  personName?: string;
  /** For a person: when the user was last in touch. */
  contactLine?: string;
  /** For a person: the time to be in touch again has come. */
  reachOut?: boolean;
  /** For a person: how many contacts are in the timeline below. */
  contacts?: number;
  /** The subtasks and contacts are hidden. */
  folded: boolean;
  /** Makes the counts a button that shows and hides what they count. */
  onFold?: () => void;
}

/** Apart, so that only tasks with a deadline are drawn again every minute. */
function DeadlineItem({ deadline, finished }: { deadline: string; finished: boolean }): ReactNode {
  const now = useNow();
  return (
    <span className={cx(css.item, finished ? css.later : deadlinePassed(deadline, now) ? css.overdue : css.deadline)}>
      <Target size={12} role="img" aria-label="Deadline" />{deadlineText(deadline, now.date)}
    </span>
  );
}

/** Title, first line of the description and the meta line: the inside of a row or card. */
export function TaskContent({ task, today, done, total, project, personName, contactLine, reachOut = false, contacts = 0, folded, onFold }: TaskContentProps): ReactNode {
  const { deadline, alerts, completedAt } = task;
  const due = isReminder(task) ? null : task.due;
  const note = task.description.split('\n').find((line) => line.trim() !== '');
  const finished = completedAt !== null;
  const hasMeta = due !== null || deadline !== null || alerts.length > 0 || total > 0 || contacts > 0 || project !== undefined || personName !== undefined;
  const steps = total > 0 && <><ListTree size={12} aria-hidden="true" />{done}/{total}</>;
  const [label, below] = contactLine === undefined ? [`${done} of ${total} subtasks done`, 'subtasks']
    : [`Timeline: ${done} of ${total} next steps done, ${contacts} ${contacts === 1 ? 'contact' : 'contacts'}`, 'timeline'];
  return (
    <>
      <div className={cx(css.title, finished && css.finished)}><InlineMarkdown text={task.title} /></div>
      {note !== undefined && <div className={css.note}><InlineMarkdown text={note} /></div>}
      {contactLine !== undefined && (
        <div className={css.meta}>
          <span className={css.contact}>{contactLine}</span>
          {reachOut && <span className={cx(css.item, css.tomorrow)}><BellRing size={12} aria-hidden="true" />Time to reach out</span>}
        </div>
      )}
      {hasMeta && (
        <div className={css.meta}>
          {total > 0 && !onFold && <span className={css.item}><ListTree size={12} role="img" aria-label="Subtasks" />{done}/{total}</span>}
          {(total > 0 || contacts > 0) && onFold && (
            <button
              type="button" className={css.fold} data-drag-too="" aria-expanded={!folded} aria-label={label}
              {...tip(`${folded ? 'Show' : 'Hide'} ${below}`, keysFor('task.collapse'))}
              onClick={(event) => { event.stopPropagation(); onFold(); }}
            >
              {steps}
              {contacts > 0 && <><History size={12} aria-hidden="true" />{contacts}</>}
              <ChevronRight size={12} aria-hidden="true" className={css.arrow} />
            </button>
          )}
          {due && (
            <span className={cx(css.item, css[finished ? 'later' : dateTone(due.date, today)])}>
              <Calendar size={12} role="img" aria-label="Date" />{dueText(due, today)}
              {due.recurring && <Repeat size={12} role="img" aria-label="Repeats" />}
            </span>
          )}
          {alerts.length > 0 && <span className={css.item}><AlarmClock size={12} role="img" aria-label="Has an alert" /></span>}
          {deadline !== null && <DeadlineItem deadline={deadline} finished={finished} />}
          {personName !== undefined && <span className={cx(css.item, css.person)}><UserRound size={12} role="img" aria-label="For" /><span>{personName}</span></span>}
          {project && <span className={cx(css.item, css.project)}><span>{project.name}</span><ProjectIcon project={project} size={12} /></span>}
        </div>
      )}
    </>
  );
}
