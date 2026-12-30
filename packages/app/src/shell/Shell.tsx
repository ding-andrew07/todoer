import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarDays, House, Menu as MenuIcon, Plus } from 'lucide-react';
import { inboxId, locate } from '@todoer/core';
import { useAppState, useSyncStatus } from '../data/index.ts';
import { getSettings, noteRecent, updateSettings, useSettings } from '../data/settings.ts';
import { Completed } from '../screens/Completed.tsx';
import { Deleted } from '../screens/Deleted.tsx';
import { Home } from '../screens/Home.tsx';
import { Project } from '../screens/Project.tsx';
import { Search } from '../screens/Search.tsx';
import { Upcoming } from '../screens/Upcoming.tsx';
import { TaskDialog } from '../tasks/TaskDialog.tsx';
import { cx, MenuHost, ToastHost, TooltipHost, useIsPhone, useIsTouch } from '../ui/index.ts';
import { Layer } from '../ui/layers.tsx';
import { Backdrop } from '../ui/Popover.tsx';
import { undoLast } from './actions.ts';
import { DialogHost, reopenQuickAdd } from './DialogHost.tsx';
import { openProjectEditor, openQuickAdd, openSearch, openShortcuts } from './dialogs.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { useRefusedNotice } from './refused.tsx';
import { closeTask, linkTo, navigate, putBehind, routeHash, taskSiblings, useLocation } from './router.ts';
import type { Route } from './router.ts';
import { Screen } from './Screen.tsx';
import { useShortcut } from './shortcuts.ts';
import { SignIn } from './SignIn.tsx';
import { Sidebar } from './Sidebar.tsx';
import css from './Shell.module.css';

export function Shell(): ReactNode {
  const { ready, problem } = useSyncStatus();
  const state = useAppState();
  if (!ready) return <div className={css.wait} role="status">Loading your tasks...</div>;
  if (problem === 'signed-out' && inboxId(state) === null) {
    return <main className={css.wait}><SignIn /></main>;
  }
  return <Main />;
}

function Main(): ReactNode {
  const state = useAppState();
  const location = useLocation();
  const phone = useIsPhone();
  const { sidebarOpen } = useSettings();
  const [drawer, setDrawer] = useState(false);
  useGlobalShortcuts();
  useRefusedNotice();
  useEffect(reopenQuickAdd, []);

  const { taskId } = location;
  const task = taskId === null ? undefined : state.tasks.get(taskId);
  // A task opened by link appears above its own project.
  const behind: Route = task && !task.deleted ? { name: 'project', id: locate(state, task).projectId } : { name: 'home' };
  const route = location.route ?? behind;

  const touch = useIsTouch();
  // Not before the task is here: until then its project is not known.
  const lost = touch && location.route === null && task !== undefined;
  useEffect(() => {
    if (lost) putBehind(behind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost]);

  const projectId = route.name === 'project' ? route.id : null;
  useEffect(() => {
    if (projectId !== null) noteRecent('project', projectId);
  }, [projectId]);
  useEffect(() => {
    if (taskId !== null) noteRecent('task', taskId);
  }, [taskId]);

  return (
    <div className={css.shell}>
      {!phone && sidebarOpen && <Sidebar />}
      <main className={css.main}>
        <ErrorBoundary key={routeHash(route)}><CurrentScreen route={route} /></ErrorBoundary>
      </main>
      {phone && <BottomBar route={route} onBrowse={() => setDrawer(true)} />}
      {phone && drawer && <Drawer onClose={() => setDrawer(false)} />}
      {taskId !== null && (
        <ErrorBoundary key={taskId} onDismiss={() => closeTask(behind)}>
          <TaskDialog taskId={taskId} siblings={taskSiblings()} onClose={() => closeTask(behind)} />
        </ErrorBoundary>
      )}
      <DialogHost />
      <MenuHost />
      <ToastHost />
      <TooltipHost />
    </div>
  );
}

function CurrentScreen({ route }: { route: Route }): ReactNode {
  const inbox = inboxId(useAppState());
  switch (route.name) {
    case 'home': return <Home />;
    case 'upcoming': return <Upcoming />;
    case 'completed': return <Completed />;
    case 'deleted': return <Deleted />;
    case 'search': return <Screen title="Search"><Search /></Screen>;
    case 'inbox': return inbox === null ? null : <Project projectId={inbox} />;
    case 'project': return <Project projectId={route.id} />;
  }
}

function useGlobalShortcuts(): void {
  useShortcut('app.undo', undoLast, { everywhere: true });
  useShortcut('app.search', () => void openSearch());
  useShortcut('app.sidebar', () => updateSettings({ sidebarOpen: !getSettings().sidebarOpen }));
  useShortcut('app.shortcuts', () => void openShortcuts());
  useShortcut('go.home', () => navigate({ name: 'home' }));
  useShortcut('go.inbox', () => navigate({ name: 'inbox' }));
  useShortcut('go.upcoming', () => navigate({ name: 'upcoming' }));
  useShortcut('go.project', () => void openSearch({ scope: 'projects' }));
  useShortcut('task.quickAdd', () => void openQuickAdd());
  useShortcut('view.addProject', () => void openProjectEditor());
}

function Drawer({ onClose }: { onClose: () => void }): ReactNode {
  const panel = useRef<HTMLDivElement>(null);
  return (
    <Layer onEscape={onClose} panel={panel}>
      <Backdrop onClose={onClose} dim />
      <div ref={panel} className={css.drawer} role="dialog" aria-modal="true" aria-label="Browse" tabIndex={-1}>
        <Sidebar onLeave={onClose} />
      </div>
    </Layer>
  );
}

const TABS: { route: Route; label: string; icon: ReactNode }[] = [
  { route: { name: 'home' }, label: 'Home', icon: <House size={22} /> },
  { route: { name: 'upcoming' }, label: 'Calendar', icon: <CalendarDays size={22} /> },
];

function BottomBar({ route, onBrowse }: { route: Route; onBrowse: () => void }): ReactNode {
  const quickAddHere = (): void => {
    openQuickAdd(route.name === 'project' ? { projectId: route.id } : {});
  };
  return (
    <>
      <button type="button" className={css.fab} aria-label="Add task" onClick={quickAddHere}><Plus size={26} /></button>
      <nav className={css.tabs} aria-label="Main">
        {TABS.map((tab) => (
          <a
            key={tab.label} {...linkTo(tab.route)} className={cx(css.tab, route.name === tab.route.name && css.current)}
            aria-current={route.name === tab.route.name ? 'page' : undefined}
          >
            {tab.icon}{tab.label}
          </a>
        ))}
        <button type="button" className={cx(css.tab, route.name === 'project' && css.current)} onClick={onBrowse}>
          <MenuIcon size={22} />Browse
        </button>
      </nav>
    </>
  );
}
