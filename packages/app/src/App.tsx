import type { ReactNode } from 'react';
import { ErrorBoundary } from './shell/ErrorBoundary.tsx';
import { Shell } from './shell/Shell.tsx';
import { useTheme } from './ui/theme.ts';

export function App(): ReactNode {
  useTheme();
  return <ErrorBoundary><Shell /></ErrorBoundary>;
}
