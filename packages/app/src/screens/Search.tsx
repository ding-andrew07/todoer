import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import {
  Archive, CalendarDays, ChevronDown, Circle, CircleCheck, CirclePlus, FolderPlus, House, Inbox, Keyboard, PanelLeft, Rows2,
  Search as SearchIcon, Settings as SettingsIcon, Pin, SquareCheck, Trash2, UserRound,
} from 'lucide-react';
import { formatDue, isPerson, personOf } from '@todoer/core';
import type { Id, Now, Project, Section, State, Task } from '@todoer/core';
import { useAppState, useNow, useSelect } from '../data/index.ts';
import { getSettings, updateSettings, useSettings } from '../data/settings.ts';
import { isReminder } from '../features.ts';
import { adjust } from '../shell/actions.ts';
import { openArchivedProjects } from '../shell/ArchivedProjects.tsx';
import { openProjectEditor, openQuickAdd, openSettings, openShortcuts } from '../shell/dialogs.ts';
import { archivedRows } from '../shell/project-tree.ts';
import { navigate, openTask } from '../shell/router.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import type { ShortcutId } from '../shell/shortcut-catalog.ts';
import { cx, Dialog, Keys, plainText, ProjectIcon, useIsPhone } from '../ui/index.ts';
import { commandMatches, findProjects, findSections, findTasks, matchingLine, projectOf } from './search-results.ts';
import css from './Search.module.css';

export interface SearchProps {
  /** "projects" lists only projects, for G then P. */
  scope?: 'all' | 'projects';
  query?: string;
  /** Given: a dialog that closes when something is picked. Left out: the content of the /search screen. */
  onClose?: () => void;
}

interface Item {
  key: string;
  icon: ReactNode;
  label: string;
  /** Second line. */
  detail?: string;
  /** Faint text at the right. */
  aside?: ReactNode;
  shortcut?: ShortcutId;
  done?: boolean;
  /** Keeps the search open. */
  stays?: boolean;
  onPick: () => void;
}

interface Group {
  label: string;
  items: Item[];
}

interface Command extends Item {
  /** What it is found by. */
  words: string;
}

const GO_TO_INBOX = 'go to uncategorized inbox';

const NAVIGATION: Command[] = [
  { key: 'home', icon: <House size={18} />, label: 'Go to Home', words: 'go to home today', shortcut: 'go.home', onPick: () => navigate({ name: 'home' }) },
  { key: 'inbox', icon: <Inbox size={18} />, label: 'Go to Uncategorized', words: GO_TO_INBOX, shortcut: 'go.inbox', onPick: () => navigate({ name: 'inbox' }) },
  { key: 'upcoming', icon: <CalendarDays size={18} />, label: 'Go to Calendar', words: 'go to calendar upcoming', shortcut: 'go.upcoming', onPick: () => navigate({ name: 'upcoming' }) },
  { key: 'completed', icon: <CircleCheck size={18} />, label: 'Go to Completed', words: 'go to completed history goals streaks', onPick: () => navigate({ name: 'completed' }) },
  { key: 'deleted', icon: <Trash2 size={18} />, label: 'Go to Recently deleted', words: 'go to recently deleted trash restore bin', onPick: () => navigate({ name: 'deleted' }) },
];

const ACTIONS: Command[] = [
  { key: 'add-task', icon: <CirclePlus size={18} />, label: 'Add task', words: 'add new task', shortcut: 'task.quickAdd', onPick: () => openQuickAdd() },
  { key: 'add-project', icon: <FolderPlus size={18} />, label: 'Add project', words: 'add new project', shortcut: 'view.addProject', onPick: () => openProjectEditor() },
  { key: 'settings', icon: <SettingsIcon size={18} />, label: 'Open settings', words: 'open settings theme goals sync preferences', onPick: () => openSettings() },
  { key: 'shortcuts', icon: <Keyboard size={18} />, label: 'Keyboard shortcuts', words: 'keyboard shortcuts help', shortcut: 'app.shortcuts', onPick: () => openShortcuts() },
  { key: 'sidebar', icon: <PanelLeft size={18} />, label: 'Show or hide the sidebar', words: 'show hide sidebar', shortcut: 'app.sidebar', onPick: () => updateSettings({ sidebarOpen: !getSettings().sidebarOpen }) },
];

const ARCHIVED: Command = {
  key: 'archived', icon: <Archive size={18} />, label: 'Archived projects', words: 'archived projects', onPick: () => openArchivedProjects(),
};

const RECENT_SHOWN = 6;
/** Results per group until "Show more" is picked. */
const LIMITS: Record<string, number> = { Projects: 6, Sections: 6, Tasks: 30, Completed: 15 };

function projectItem(project: Project): Item {
  return {
    key: `project ${project.id}`, icon: <ProjectIcon project={project} />, label: project.name,
    aside: project.archivedAt === null ? undefined : 'Archived',
    onPick: () => navigate({ name: 'project', id: project.id }),
  };
}

function taskItem(state: State, now: Now, task: Task, query: string, among?: readonly Id[]): Item {
  const project = projectOf(state, task);
  const done = task.completedAt !== null;
  const line = matchingLine(state, task, query);
  const person = personOf(state, task);
  // The same shapes as the checkboxes.
  const [Open, Done] = isPerson(state, task) ? [UserRound, CircleCheck] : isReminder(task) ? [Pin, SquareCheck] : [Circle, CircleCheck];
  return {
    key: `task ${task.id}`, icon: done ? <Done size={18} /> : <Open size={18} color={isReminder(task) && task.priority === 4 ? 'var(--reminder)' : `var(--p${task.priority})`} />,
    label: plainText(task.title), detail: line === null ? undefined : plainText(line), done,
    aside: (
      <>
        {person && <span className={css.project}>{plainText(person.title)}</span>}
        {!done && task.due && <span>{formatDue(task.due, now)}</span>}
        {project && <><span className={css.project}>{project.name}</span><ProjectIcon project={project} size={14} /></>}
      </>
    ),
    onPick: () => openTask(task.id, among),
  };
}

function recentItems(state: State, now: Now, recent: readonly { type: 'task' | 'project'; id: Id }[]): Item[] {
  return recent.flatMap(({ type, id }) => {
    const found = type === 'task' ? state.tasks.get(id) : state.projects.get(id);
    if (!found || found.deleted) return [];
    return ['name' in found ? projectItem(found) : taskItem(state, now, found, '')];
  }).slice(0, RECENT_SHOWN);
}

export function Search({ scope = 'all', query = '', onClose }: SearchProps): ReactNode {
  const [text, setText] = useState(query);
  const [expanded, setExpanded] = useState<readonly string[]>([]);
  const [active, setActive] = useState(0);
  const { recent } = useSettings();
  const state = useAppState();
  const now = useNow();
  const phone = useIsPhone();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const byKey = useRef(false);

  const all = scope === 'all';
  const wanted = text.trim();
  const found = useSelect((s) => ({
    projects: !all || wanted !== '' ? findProjects(s, wanted) : [],
    sections: all ? findSections(s, wanted) : [],
    tasks: all ? findTasks(s, wanted) : { open: [], completed: [] },
  }), [wanted, all]);

  // Phones have a drawer instead of the sidebar.
  const actions = phone ? ACTIONS.filter((c) => c.shortcut !== 'app.sidebar') : ACTIONS;
  const groups: Group[] = [];
  /** `make` runs only for the items shown, because a short query can match thousands of tasks. */
  const add = <T,>(label: string, matches: readonly T[], make: (match: T) => Item, limit = LIMITS[label] ?? Infinity): void => {
    if (matches.length === 0) return;
    const end = expanded.includes(label) ? matches.length : limit;
    const items = matches.slice(0, end).map(make);
    if (matches.length > end) {
      items.push({
        key: `more ${label}`, icon: <ChevronDown size={18} />, label: `Show ${matches.length - end} more`, stays: true,
        onPick: () => setExpanded([...expanded, label]),
      });
    }
    groups.push({ label, items });
  };
  const same = (item: Item): Item => item;

  if (!all) {
    add('Projects', found.projects, projectItem, Infinity);
  } else if (wanted === '') {
    add('Recently viewed', recentItems(state, now, recent), same);
    add('Navigation', NAVIGATION, same);
    add('Actions', actions, same);
  } else {
    const commands = [...NAVIGATION, ...actions, ...(archivedRows(state).length > 0 ? [ARCHIVED] : [])];
    add('Commands', commands.filter((c) => commandMatches(c.words, wanted)), same);
    // "Go to Uncategorized" is already there.
    add('Projects', found.projects.filter((p) => !p.isInbox || !commandMatches(GO_TO_INBOX, wanted)), projectItem);
    add('Sections', found.sections, ({ section, project }) => ({
      key: `section ${section.id}`, icon: <Rows2 size={18} />, label: section.name,
      aside: <><span className={css.project}>{project.name}</span><ProjectIcon project={project} size={14} /></>,
      onPick: () => {
        navigate({ name: 'project', id: project.id });
        revealSection(section);
      },
    }));
    const ids = [...found.tasks.open, ...found.tasks.completed].map((t) => t.id);
    const make = (task: Task): Item => taskItem(state, now, task, wanted, ids);
    add('Tasks', found.tasks.open, make);
    add('Completed', found.tasks.completed, make);
  }
  const nothing = groups.length === 0;
  if (all && wanted !== '') {
    add('Add', [wanted], (title) => ({
      key: 'add', icon: <CirclePlus size={18} />, label: `Add task "${title}"`, onPick: () => openQuickAdd({ title }),
    }));
  }

  const items = groups.flatMap((g) => g.items);
  const current = Math.min(active, items.length - 1);
  const optionId = (index: number): string => `${id}-${index}`;

  useEffect(() => {
    // Only when the keyboard moved it: following the mouse would scroll the list under it.
    if (byKey.current) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    byKey.current = false;
  }, [current]);

  const pick = (item: Item): void => {
    if (!item.stays) onClose?.();
    item.onPick();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing || items.length === 0) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      byKey.current = true;
      setActive((current + step + items.length) % items.length);
    } else if (event.key === 'Enter') pick(items[current]!);
    else return;
    event.preventDefault();
  };

  let index = 0;
  const label = all ? 'Search' : 'Go to project';
  const content = (
    <div className={cx(css.search, onClose && css.inDialog)}>
      <div className={css.field}>
        <SearchIcon size={20} aria-hidden="true" />
        <input
          type="search" data-autofocus="" aria-label={label} autoComplete="off" spellCheck={false} maxLength={300}
          placeholder={all ? 'Search or type a command' : 'Go to project'} value={text}
          aria-controls={`${id}-list`} aria-activedescendant={current >= 0 ? optionId(current) : undefined}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
            setExpanded([]);
            list.current?.scrollTo({ top: 0 });
          }}
        />
      </div>
      <p className="visually-hidden" role="status">{nothing ? 'Nothing found' : ''}</p>
      {nothing && <p className={css.nothing} aria-hidden="true">Nothing found{wanted === '' ? '' : ` for "${wanted}"`}</p>}
      <div ref={list} id={`${id}-list`} role="listbox" aria-label="Results" className={css.list}>
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label} className={css.group}>
            <div className={css.heading} aria-hidden="true">{group.label}</div>
            {group.items.map((item) => {
              const at = index++;
              return (
                <div
                  key={item.key} id={optionId(at)} role="option" aria-selected={at === current}
                  className={cx(css.item, at === current && css.active, item.done && css.done)}
                  // Keeps the focus, and with it the keyboard, in the field.
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerMove={() => { if (at !== current) setActive(at); }}
                  onClick={() => pick(item)}
                >
                  <span className={css.icon}>{item.icon}</span>
                  <span className={css.text}>
                    <span className={css.label}>{item.label}</span>
                    {item.detail && <span className={css.detail}>{item.detail}</span>}
                  </span>
                  {item.aside && <span className={css.aside}>{item.aside}</span>}
                  {item.shortcut && <Keys keys={keysFor(item.shortcut)} />}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
  return onClose
    ? <Dialog label={label} onClose={onClose} width={640} top={window.innerHeight < 700 ? 60 : 160} className={css.dialog}>{content}</Dialog>
    : content;
}

/** Unfolds a section and scrolls to it once its project is on screen. */
function revealSection({ id, name, collapsed }: Section): void {
  if (collapsed) adjust({ type: 'section.update', id, fields: { collapsed: false } });
  let tries = 60;
  const look = (): void => {
    const main = document.querySelector('main');
    const heading = main?.querySelector(`[data-section-heading="${CSS.escape(id)}"], [data-group-head="${CSS.escape(id)}"]`)
      ?? [...(main?.querySelectorAll('h2, h3') ?? [])].find((h) => h.textContent.trim() === name);
    if (heading) heading.scrollIntoView({ block: 'start', inline: 'center' });
    else if (--tries > 0) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
