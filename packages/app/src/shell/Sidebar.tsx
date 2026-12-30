import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import {
  Archive, CalendarDays, ChevronRight, CircleCheck, CirclePlus, Ellipsis, House, PanelLeft, Plus, Search,
  Settings as SettingsIcon, Trash2,
} from 'lucide-react';
import { DndContext, MouseSensor, pointerWithin, TouchSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent, DragMoveEvent } from '@dnd-kit/core';
import { homeCount, inboxId, openCounts } from '@todoer/core';
import type { Id, Project } from '@todoer/core';
import { useAppState, useSelect } from '../data/index.ts';
import { getSettings, updateSettings, useSettings } from '../data/settings.ts';
import { cx, IconButton, openContextMenu, openMenu, ProjectIcon, tip } from '../ui/index.ts';
import { act } from './actions.ts';
import { openProjectEditor, openQuickAdd, openSearch, openSettings } from './dialogs.ts';
import { openArchivedProjects } from './ArchivedProjects.tsx';
import { projectMenu } from './project-menu.tsx';
import { dropCommand, inboxInUse, projectRows } from './project-tree.ts';
import type { DropZone, ProjectRow } from './project-tree.ts';
import { linkTo, routeHash, useLocation } from './router.ts';
import type { Route } from './router.ts';
import { keysFor } from './shortcut-catalog.ts';
import { SyncBadge } from './SyncBadge.tsx';
import css from './Sidebar.module.css';

/** `onLeave` closes the drawer on phones after something was picked. */
export function Sidebar({ onLeave }: { onLeave?: () => void }): ReactNode {
  const state = useAppState();
  const { route } = useLocation();
  const { foldedProjects } = useSettings();
  const counts = useSelect(openCounts);
  const home = useSelect(homeCount);
  const rows = projectRows(state, new Set(foldedProjects));
  const inbox = state.projects.get(inboxId(state) ?? '');
  const showInbox = useSelect(inboxInUse);
  const archived = [...state.projects.values()].some((p) => !p.deleted && p.archivedAt !== null);
  const favorites = projectRows(state).filter((r) => r.project.favorite);
  const isAt = (r: Route): boolean => route !== null && routeHash(route) === routeHash(r);

  return (
    <nav className={css.sidebar} aria-label="Main">
      <div className={css.top}>
        <IconButton label="Close sidebar" shortcut={keysFor('app.sidebar')} onClick={onLeave ?? (() => updateSettings({ sidebarOpen: false }))}>
          <PanelLeft size={20} />
        </IconButton>
        <IconButton label="Search" shortcut={keysFor('app.search')} onClick={() => { onLeave?.(); openSearch(); }}>
          <Search size={20} />
        </IconButton>
      </div>
      <div className={css.scroll}>
        <button
          type="button" className={cx(css.row, css.add)} onClick={() => { onLeave?.(); openQuickAdd(); }}
          {...tip('Add task', keysFor('task.quickAdd'))}
        >
          <CirclePlus size={22} fill="var(--accent-fill)" color="var(--sidebar)" />
          Add task
        </button>
        <NavLink route={{ name: 'home' }} label="Home" icon={<House size={20} />} count={home} hot active={isAt({ name: 'home' })} onLeave={onLeave} keys={keysFor('go.home')} />
        <NavLink route={{ name: 'upcoming' }} label="Calendar" icon={<CalendarDays size={20} />} active={isAt({ name: 'upcoming' })} onLeave={onLeave} keys={keysFor('go.upcoming')} />

        {favorites.length > 0 && (
          <section aria-label="Favorites">
            <div className={css.heading}><h2>Favorites</h2></div>
            {favorites.map(({ project }) => (
              <ProjectLink
                key={project.id} project={project} count={counts.get(project.id)}
                active={isAt({ name: 'project', id: project.id })} onLeave={onLeave}
              />
            ))}
          </section>
        )}

        <section aria-label="Projects">
          <div className={css.heading}>
            <h2>Projects</h2>
            <IconButton label="Add project" shortcut={keysFor('view.addProject')} size={24} onClick={() => openProjectEditor()}>
              <Plus size={18} />
            </IconButton>
          </div>
          {/* First, and only while something is in it: it cannot be moved, nested, archived or deleted. */}
          {inbox && showInbox && (
            <ProjectLink
              project={inbox} count={counts.get(inbox.id)}
              active={isAt({ name: 'inbox' }) || isAt({ name: 'project', id: inbox.id })} onLeave={onLeave}
            />
          )}
          <ProjectTree rows={rows} counts={counts} isActive={(id) => isAt({ name: 'project', id })} onLeave={onLeave} />
          {archived && (
            <button type="button" className={cx(css.row, css.archived)} onClick={() => { onLeave?.(); openArchivedProjects(); }}>
              <Archive size={18} /> Archived projects
            </button>
          )}
        </section>
      </div>
      <SyncBadge />
      <div className={css.bottom}>
        <button type="button" className={cx(css.row, css.account)} onClick={() => { onLeave?.(); openSettings(); }}>
          <SettingsIcon size={18} /> Settings
        </button>
        <a className={css.bottomLink} {...linkTo({ name: 'completed' }, onLeave)} aria-label="Completed" {...tip('Completed')}>
          <CircleCheck size={18} />
        </a>
        <a className={css.bottomLink} {...linkTo({ name: 'deleted' }, onLeave)} aria-label="Recently deleted" {...tip('Recently deleted')}>
          <Trash2 size={18} />
        </a>
      </div>
    </nav>
  );
}

interface NavLinkProps {
  route: Route;
  label: string;
  icon: ReactNode;
  count?: number;
  /** Shows the count in the accent color. */
  hot?: boolean;
  active: boolean;
  keys: string;
  onLeave?: () => void;
}

function NavLink({ route, label, icon, count, hot = false, active, keys, onLeave }: NavLinkProps): ReactNode {
  return (
    <a
      className={cx(css.row, active && css.active)} {...linkTo(route, onLeave)} aria-current={active ? 'page' : undefined}
      {...tip(`Go to ${label}`, keys)}
    >
      {icon}
      <span className={css.name}>{label}</span>
      <Count value={count} hot={hot} />
    </a>
  );
}

function Count({ value = 0, hot = false }: { value?: number; hot?: boolean }): ReactNode {
  if (value === 0) return null;
  return <span className={cx(css.count, hot && css.hot)}><span className="visually-hidden">, open tasks: </span>{value}</span>;
}

interface ProjectLinkProps {
  project: Project;
  count?: number;
  active: boolean;
  onLeave?: () => void;
}

function ProjectLink({ project, count, active, onLeave }: ProjectLinkProps): ReactNode {
  const label = `Menu for ${project.name}`;
  const onMore = (event: MouseEvent): void =>
    openMenu({ anchor: event.currentTarget, items: projectMenu(project), label });
  return (
    <div
      className={cx(css.row, css.project, active && css.active)} data-project-drop={project.id}
      onContextMenu={(event) => {
        // Holding a finger on a row drags it; there the menu has a button of its own.
        if ((event.nativeEvent as PointerEvent).pointerType === 'touch') event.preventDefault();
        else openContextMenu(event, label, projectMenu(project));
      }}
    >
      <a
        className={css.link} {...linkTo(project.isInbox ? { name: 'inbox' } : { name: 'project', id: project.id }, onLeave)} draggable={false}
        aria-current={active ? 'page' : undefined}
      >
        <ProjectIcon project={project} />
        <span className={css.name}>{project.name}</span>
        <Count value={count} />
      </a>
      <IconButton label={label} size={24} className={css.more} onClick={onMore}><Ellipsis size={18} /></IconButton>
    </div>
  );
}

// ---------- Project tree with drag and drop ----------

interface ProjectTreeProps {
  rows: ProjectRow[];
  counts: ReadonlyMap<Id, number>;
  isActive: (id: Id) => boolean;
  onLeave?: () => void;
}

interface Drop {
  over: Id;
  zone: DropZone;
}

function ProjectTree({ rows, counts, isActive, onLeave }: ProjectTreeProps): ReactNode {
  const [drop, setDrop] = useState<Drop | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 6 } }),
  );

  // M can close the sidebar under a drag; dnd-kit then still reports a drop, where nothing is to be seen.
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  /** The outer quarters of a row mean before and after, the middle means inside. */
  const find = ({ active, over, activatorEvent, delta }: DragMoveEvent | DragEndEvent): Drop | null => {
    if (!over) return null;
    const start = 'touches' in activatorEvent
      ? (activatorEvent as TouchEvent).touches[0]!.clientY : (activatorEvent as globalThis.MouseEvent).clientY;
    const at = (start + delta.y - over.rect.top) / over.rect.height;
    const zone: DropZone = at < 0.25 ? 'before' : at > 0.75 ? 'after' : 'inside';
    const target = { over: String(over.id), zone };
    return dropCommand(rows, String(active.id), target.over, zone) ? target : null;
  };

  const onDragEnd = (event: DragEndEvent): void => {
    swallowClick();
    if (!alive.current) return;
    setDrop(null);
    const target = find(event);
    const command = target && dropCommand(rows, String(event.active.id), target.over, target.zone);
    if (!command) return;
    act(command);
    if (target.zone === 'inside') setFolded(target.over, false);
  };

  return (
    <DndContext
      sensors={sensors} collisionDetection={pointerWithin} autoScroll={{ threshold: { x: 0, y: 0.15 } }}
      onDragMove={(event) => setDrop((old) => {
        const next = find(event);
        return old?.over === next?.over && old?.zone === next?.zone ? old : next;
      })}
      onDragEnd={onDragEnd} onDragCancel={() => setDrop(null)}
    >
      <ul>
        {rows.map((row) => (
          <TreeRow key={row.project.id} row={row} zone={drop?.over === row.project.id ? drop.zone : null}>
            <ProjectLink
              project={row.project} count={counts.get(row.project.id)} active={isActive(row.project.id)} onLeave={onLeave}
            />
          </TreeRow>
        ))}
      </ul>
    </DndContext>
  );
}

function setFolded(id: Id, folded: boolean): void {
  const others = getSettings().foldedProjects.filter((other) => other !== id);
  updateSettings({ foldedProjects: folded ? [...others, id] : others });
}

/** Letting go of a dragged link still produces a click, which would open it. */
function swallowClick(): void {
  const swallow = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, true), 50);
}

function TreeRow({ row, zone, children }: { row: ProjectRow; zone: DropZone | null; children: ReactNode }): ReactNode {
  const { project, depth, hasChildren } = row;
  const { foldedProjects } = useSettings();
  const folded = foldedProjects.includes(project.id);
  const drag = useDraggable({ id: project.id });
  const target = useDroppable({ id: project.id });
  return (
    <li
      ref={(element) => {
        drag.setNodeRef(element);
        target.setNodeRef(element);
      }}
      {...drag.listeners}
      className={cx(css.treeRow, hasChildren && css.parent, drag.isDragging && css.dragging, zone && css[zone])}
      // Below a parent whose children are showing means among them.
      style={{ '--depth': depth, '--line-depth': zone === 'after' && hasChildren && !folded ? depth + 1 : depth }}
    >
      {children}
      {hasChildren && (
        <button
          type="button" className={cx(css.fold, !folded && css.unfolded)} onClick={() => setFolded(project.id, !folded)}
          aria-expanded={!folded} aria-label={`Subprojects of ${project.name}`}
        >
          <ChevronRight size={16} />
        </button>
      )}
    </li>
  );
}
