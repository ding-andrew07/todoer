import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Id } from '@todoer/core';
import { updateSettings, useSettings } from '../data/settings.ts';
import { Screen } from '../shell/Screen.tsx';
import { useShortcut } from '../shell/shortcuts.ts';
import { Calendar } from './calendar/Calendar.tsx';
import type { Period } from './calendar/dates.ts';

export interface UpcomingProps {
  /** Only this project's tasks and no Screen around it: the calendar layout of a project. */
  projectId?: Id;
}

const PERIODS: readonly Period[] = ['month', 'week', 'list'];

export function Upcoming({ projectId }: UpcomingProps): ReactNode {
  return projectId === undefined ? <AllProjects /> : <OneProject projectId={projectId} />;
}

function AllProjects(): ReactNode {
  const { upcomingLayout } = useSettings();
  const change = (period: Period): void => updateSettings({ upcomingLayout: period });
  useShortcut('view.layout', () => change(PERIODS[(PERIODS.indexOf(upcomingLayout) + 1) % PERIODS.length]!));
  return (
    <Screen title="Calendar" wide>
      <Calendar periods={PERIODS} period={upcomingLayout} onPeriod={change} />
    </Screen>
  );
}

/** A project has a list layout of its own. */
function OneProject({ projectId }: { projectId: Id }): ReactNode {
  const [period, setPeriod] = useState<Period>('month');
  return <Calendar projectId={projectId} periods={['month', 'week']} period={period} onPeriod={setPeriod} />;
}
