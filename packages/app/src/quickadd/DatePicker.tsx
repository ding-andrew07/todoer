import { useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { addDays, formatDue, nextDueIn, parseDue, upcoming } from '@todoer/core';
import type { Due, ISODate, Task } from '@todoer/core';
import { Ban, CalendarArrowUp, CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, Circle, Clock, FastForward, Repeat, Sun } from 'lucide-react';
import { deviceZone, useNow, useSelect } from '../data/index.ts';
import { DATE_TEXT_LIMIT } from '../data/limits.ts';
import { useSettings } from '../data/settings.ts';
import { Button, cx, IconButton, openMenu, Popover } from '../ui/index.ts';
import { listKeys, optionId, OptionList } from './OptionList.tsx';
import {
  addMonth, dayInWeek, dayOf, dueOn, isTimed, longDay, monthDays, monthLabel, monthOf, readDate, readTime, repeatChoices, setDay, setTime,
  shortDay, timeLabel, timeOf,
  zoneText,
} from './when.ts';
import css from './pickers.module.css';

/**
 * Only the content: openDatePicker() puts it in a popover, Quick Add can embed it. A pick calls
 * onPick once and then onClose. For several tasks at once `value` is null.
 */
export type DatePickerProps = { onClose: () => void } & (
  | { kind: 'due'; value: Due | null; onPick: (due: Due | null) => void }
  | { kind: 'deadline'; value: Task['deadline']; onPick: (deadline: Task['deadline']) => void }
);

export function DatePicker(props: DatePickerProps): ReactNode {
  const { kind, onClose } = props;
  const now = useNow();
  const value = props.kind === 'due' ? props.value : props.value === null ? null : dueOn(dayOf(props.value), timeOf(props.value));
  const [start] = useState(() => (value ? (value.recurring ? value.string : formatDue(value, now)) : ''));
  const [text, setText] = useState(start);
  const [timeButton, setTimeButton] = useState<Element | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const noteId = useId();

  const pick = (due: Due | null): void => {
    if (props.kind === 'due') props.onPick(due);
    else props.onPick(due && due.date);
    onClose();
  };

  const changed = text.trim() !== '' && text !== start;
  const read = changed ? readDate(text, value, now) : null;
  const typed = read && (kind === 'due' || !read.recurring) ? read : null;

  const nextWeek = parseDue('next week', now)!.date;
  const postponed = value && nextDueIn(value, now, deviceZone());
  const quick = [
    { label: 'Today', icon: <CalendarDays size={18} color="var(--date-today)" />, day: now.date },
    { label: 'Tomorrow', icon: <Sun size={18} color="var(--date-tomorrow)" />, day: addDays(now.date, 1) },
    { label: 'Next week', icon: <CalendarArrowUp size={18} color="var(--date-week)" />, day: nextWeek },
  ];

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const stops = [field.current!, ...top.current!.querySelectorAll<HTMLElement>('button')];
    const next = stops.indexOf(document.activeElement as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1);
    const day = top.current!.parentElement!.querySelector<HTMLElement>('[data-day][tabindex="0"]');
    (stops[next] ?? (next > 0 ? day : null))?.focus();
    event.preventDefault();
  };

  const openRepeat = (anchor: Element): void => openMenu({
    anchor, label: 'Repeat',
    items: [
      ...repeatChoices(value, now).map(({ label, due }) => ({
        label, checked: value?.recurring === true && value.string === due.string && !value.zone, onSelect: () => pick(due),
      })),
      {
        label: 'Custom…',
        onSelect: () => {
          setText('every ');
          field.current?.focus();
        },
      },
      ...(value?.recurring
        ? [{ kind: 'divider' as const }, { label: 'Does not repeat', onSelect: () => pick(dueOn(dayOf(value.date), timeOf(value.date))) }]
        : []),
    ],
  });

  return (
    <div>
      <div ref={top} onKeyDown={onKeyDown}>
        <input
          ref={field} data-autofocus="" className={css.field} aria-label="Type a date" aria-describedby={noteId}
          placeholder="Type a date" autoComplete="off" maxLength={DATE_TEXT_LIMIT} value={text}
          onFocus={(e) => { if (e.target.value === start) e.target.select(); }}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (typed) pick(typed);
            else if (!changed) onClose();
          }}
        />
        <div id={noteId} aria-live="polite">
          {typed && (
            <div className={css.group}>
              <button type="button" className={css.item} onClick={() => pick(typed)}>
                {typed.recurring ? <Repeat size={18} /> : <CalendarCheck size={18} />}
                <span className={css.label}>{formatDue(typed, now)}</span>
                <span className={css.hint}>{shortDay(dayOf(typed.date), now.date)}</span>
              </button>
            </div>
          )}
          {changed && !typed && (
            <p className={css.note}>{read ? 'A deadline cannot repeat' : `Not a date yet. Try "fri 3pm" or "${kind === 'due' ? 'every month' : 'jan 5'}"`}</p>
          )}
          {!changed && value?.zone && <p className={css.note}>Repeats by {zoneText(value.zone)}</p>}
        </div>
        <div className={css.group}>
          {quick.map(({ label, icon, day }) => (
            <button key={label} type="button" aria-label={label} className={css.item} onClick={() => pick(setDay(value, day))}>
              {icon}
              <span className={css.label}>{label}</span>
              <span className={css.hint}>{shortDay(day, now.date)}</span>
            </button>
          ))}
          {postponed && (
            <button type="button" aria-label="Postpone" className={css.item} onClick={() => pick(postponed)}>
              <FastForward size={18} />
              <span className={css.label}>Postpone</span>
              <span className={css.hint}>{shortDay(dayOf(postponed.date), now.date)}</span>
            </button>
          )}
          <button type="button" className={css.item} onClick={() => pick(null)}>
            <Ban size={18} />
            <span className={css.label}>{kind === 'due' ? 'No date' : 'No deadline'}</span>
          </button>
        </div>
      </div>
      <Month value={value && dayOf(value.date)} preview={typed && dayOf(typed.date)} today={now.date} onPick={(day) => pick(setDay(value, day))} />
      <div className={css.footer}>
        <Button icon={<Clock size={16} />} aria-haspopup="dialog" onClick={(e) => setTimeButton(e.currentTarget)}>
          {value && isTimed(value) ? timeLabel(timeOf(value.date)!) : 'Time'}
        </Button>
        {kind === 'due' && <Button icon={<Repeat size={16} />} aria-haspopup="menu" onClick={(e) => openRepeat(e.currentTarget)}>Repeat</Button>}
      </div>
      {timeButton && (
        <Popover anchor={timeButton} label="Time" width={180} onClose={() => setTimeButton(null)}>
          <TimeList value={value && timeOf(value.date)} onPick={(time) => pick(setTime(value, time, now))} />
        </Popover>
      )}
    </div>
  );
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function Month({ value, preview, today, onPick }: {
  value: ISODate | null; preview: ISODate | null; today: ISODate; onPick: (day: ISODate) => void;
}): ReactNode {
  const { weekStart } = useSettings();
  const [focus, setFocus] = useState(value ?? today);
  const [followed, setFollowed] = useState(preview);
  if (preview !== followed) {
    setFollowed(preview);
    if (preview) setFocus(preview);
  }
  const month = monthOf(focus);
  const days = monthDays(month, weekStart);
  const busy = useSelect(
    (state) => new Set(upcoming(state, days[0]!, days.at(-1)!).filter((d) => d.tasks.length > 0).map((d) => d.date)), [month, weekStart],
  );
  const table = useRef<HTMLTableElement>(null);
  const moveTo = (day: ISODate): void => {
    setFocus(day);
    // After React has drawn the new month.
    requestAnimationFrame(() => table.current?.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus());
  };
  const inMonth = (by: number): ISODate => {
    const target = addMonth(month, by);
    const same = `${target}${focus.slice(7)}`;
    return monthDays(target).includes(same) ? same : addDays(`${addMonth(target, 1)}-01`, -1);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const to: Record<string, () => ISODate> = {
      ArrowLeft: () => addDays(focus, -1), ArrowRight: () => addDays(focus, 1),
      ArrowUp: () => addDays(focus, -7), ArrowDown: () => addDays(focus, 7),
      Home: () => addDays(focus, -dayInWeek(focus, weekStart)), End: () => addDays(focus, 6 - dayInWeek(focus, weekStart)),
      PageUp: () => inMonth(-1), PageDown: () => inMonth(1),
    };
    const go = to[event.key];
    if (!go) return;
    event.preventDefault();
    moveTo(go());
  };
  const selected = preview ?? value;
  return (
    <div className={css.group}>
      <div className={css.months}>
        <h3 aria-live="polite">{monthLabel(month)}</h3>
        <IconButton label="Previous month" onClick={() => setFocus(inMonth(-1))}><ChevronLeft size={18} /></IconButton>
        <IconButton label="This month" onClick={() => setFocus(today)}><Circle size={10} /></IconButton>
        <IconButton label="Next month" onClick={() => setFocus(inMonth(1))}><ChevronRight size={18} /></IconButton>
      </div>
      <table ref={table} className={css.grid} onKeyDown={onKeyDown}>
        <thead>
          <tr>{[...WEEKDAYS.slice(weekStart), ...WEEKDAYS.slice(0, weekStart)].map((d) => <th key={d} scope="col" abbr={d}>{d[0]}</th>)}</tr>
        </thead>
        <tbody>
          {[0, 1, 2, 3, 4, 5].map((week) => (
            <tr key={week}>
              {days.slice(week * 7, week * 7 + 7).map((day) => (
                <td key={day}>
                  <button
                    type="button" data-day={day} tabIndex={day === focus ? 0 : -1} aria-pressed={day === selected}
                    aria-label={`${longDay(day)}${busy.has(day) ? ', has tasks' : ''}`} aria-current={day === today ? 'date' : undefined}
                    className={cx(css.day, monthOf(day) !== month && css.outside, day === today && css.today, busy.has(day) && css.busy)}
                    onClick={() => onPick(day)}
                  >
                    {Number(day.slice(8))}
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

function TimeList({ value, onPick }: { value: string | null; onPick: (time: string | null) => void }): ReactNode {
  const now = useNow();
  const id = useId();
  const [text, setText] = useState('');
  const [active, setActive] = useState(() => Math.max(0, HALF_HOURS.findIndex((t) => t >= (value ?? now.time))));
  const typed = readTime(text, now);
  const times: (string | null)[] = text.trim() !== '' ? (typed ? [typed] : []) : [...HALF_HOURS, ...(value ? [null] : [])];
  const at = Math.min(active, Math.max(0, times.length - 1));
  const pick = (i: number): void => onPick(times[i]!);
  return (
    <>
      <input
        data-autofocus="" className={css.field} aria-label="Type a time" placeholder="Type a time" autoComplete="off" value={text}
        role="combobox" aria-expanded aria-controls={id} aria-activedescendant={times.length > 0 ? optionId(id, at) : undefined}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { listKeys(e, times.length, at, setActive, pick); }}
      />
      {times.length === 0 ? <p className={css.note}>Not a time yet. Try "3pm" or "15:30"</p> : (
        <OptionList
          id={id} label="Times" active={at} onActive={setActive} onPick={pick}
          options={times.map((t) => ({ key: t ?? 'none', label: t ? timeLabel(t) : 'No time', checked: t !== null && t === value }))}
        />
      )}
    </>
  );
}
