import { useState } from 'react';
import type { ReactNode } from 'react';
import { parseQuickAdd } from '@todoer/core';
import type { Alert, AlertDraft, Due, Task } from '@todoer/core';
import { AlarmClock, Check, X } from 'lucide-react';
import { newId, useNow } from '../data/index.ts';
import { ALERTS_LIMIT, DATE_TEXT_LIMIT } from '../data/limits.ts';
import { IconButton } from '../ui/index.ts';
import { alertLabel, isTimed, sameAlert } from './when.ts';
import css from './pickers.module.css';

export interface AlertsPickerProps {
  value: readonly Alert[];
  /** Alerts "before" need a time to count from. */
  due: Due | null;
  deadline: Task['deadline'];
  /** Called with the whole list after every change; the picker stays open. */
  onChange: (alerts: Alert[]) => void;
  onClose: () => void;
}

const MINUTES = [0, 10, 30, 60, 120, 1440, 10080];
/** Before a deadline without a time, at 9:00 in the morning. */
const DAYS = [0, 1440, 2880, 10080];

/** Only the content: openAlertsPicker() puts it in a popover. */
export function AlertsPicker({ value, due, deadline, onChange, onClose }: AlertsPickerProps): ReactNode {
  const now = useNow();
  const [alerts, setAlerts] = useState<readonly Alert[]>(value);
  const [text, setText] = useState('');
  const timed = isTimed(due);

  const full = alerts.length >= ALERTS_LIMIT;
  const change = (next: Alert[]): void => {
    if (next.length > ALERTS_LIMIT) return;
    setAlerts(next);
    onChange(next);
  };
  const toggle = (alert: AlertDraft): void => {
    const without = alerts.filter((a) => !sameAlert(a, alert));
    change(without.length < alerts.length ? without : [...alerts, { ...alert, id: newId() }]);
  };
  const groups: { label: string; items: AlertDraft[] }[] = [
    ...(timed ? [{ label: 'Before the task', items: MINUTES.map((minutesBefore) => ({ type: 'relative' as const, minutesBefore })) }] : []),
    ...(deadline === null ? [] : [{
      label: 'Before the deadline',
      items: (deadline.length > 10 ? MINUTES : DAYS).map((minutesBefore) => ({ type: 'deadline' as const, minutesBefore })),
    }]),
  ];
  const others = alerts.filter((a) => !groups.some((g) => g.items.some((item) => sameAlert(item, a))));

  // The same words as after "!" in Quick Add.
  const written = `!${text.trim()}`;
  const read = parseQuickAdd(written, { now, projects: [], sections: [] });
  const whole = read.tokens.length === 1 && read.tokens[0]!.end === written.length ? read.alerts[0] ?? null : null;
  // "1 hour before" counts from the deadline when that is the date of the task.
  const typed: AlertDraft | null = whole?.type === 'relative' && !due && deadline !== null ? { ...whole, type: 'deadline' } : whole;
  const usable = typed && (typed.type === 'absolute' || (typed.type === 'deadline' ? deadline !== null : timed)) ? typed : null;
  const add = (): void => {
    if (!usable) return;
    if (!alerts.some((a) => sameAlert(a, usable))) change([...alerts, { ...usable, id: newId() }]);
    setText('');
  };

  return (
    <div>
      <input
        data-autofocus="" className={css.field} aria-label="Type an alert" autoComplete="off" maxLength={DATE_TEXT_LIMIT} value={text}
        placeholder={timed || (!due && deadline !== null && deadline.length > 10) ? '45 min before, or fri 9am' : 'Day and time, such as fri 9am'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (text.trim() === '') onClose();
          else add();
        }}
      />
      {full && <p className={css.note}>A task has at most {ALERTS_LIMIT} alerts. Remove one to add another.</p>}
      {usable && !full && (
        <div className={css.group}>
          <button type="button" className={css.item} onClick={add}>
            <AlarmClock size={18} /><span className={css.label}>{alertLabel(usable, now)}</span><span className={css.hint}>Add</span>
          </button>
        </div>
      )}
      {text.trim() !== '' && !usable && (
        <p className={css.note}>{typed ? `The task needs a ${typed.type === 'deadline' ? 'deadline' : 'time'} for this` : 'Not an alert yet. It needs a day and a time'}</p>
      )}
      {others.length > 0 && (
        <div className={css.group}>
          {others.map((alert) => (
            <div key={alert.id} className={css.item}>
              <AlarmClock size={18} />
              <span className={css.label}>{alertLabel(alert, now)}</span>
              <IconButton label={`Remove alert ${alertLabel(alert, now)}`} size={24} onClick={() => change(alerts.filter((a) => a !== alert))}>
                <X size={16} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {groups.map(({ label, items }) => (
        <div key={label} className={css.group} role="group" aria-label={label}>
          {items.map((alert) => {
            const on = alerts.some((a) => sameAlert(a, alert));
            return (
              <button key={alertLabel(alert, now)} type="button" aria-pressed={on} disabled={full && !on} className={css.item} onClick={() => toggle(alert)}>
                <span className={css.label}>{alertLabel(alert, now)}</span>
                {on ? <Check size={16} /> : alert.type === 'deadline' && deadline!.length === 10 && <span className={css.hint}>9:00 AM</span>}
              </button>
            );
          })}
        </div>
      ))}
      {groups.length === 0 && <p className={css.note}>Give the task a time or a deadline to be alerted before it.</p>}
    </div>
  );
}
