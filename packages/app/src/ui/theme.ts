import { useEffect, useSyncExternalStore } from 'react';
import { getSettings, subscribeSettings } from '../data/settings.ts';

const systemLight = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: light)');

export function resolvedTheme(): 'dark' | 'light' {
  const { theme } = getSettings();
  if (theme !== 'system') return theme;
  return systemLight().matches ? 'light' : 'dark';
}

function subscribe(listener: () => void): () => void {
  const media = systemLight();
  const stop = subscribeSettings(listener);
  media.addEventListener('change', listener);
  return () => {
    stop();
    media.removeEventListener('change', listener);
  };
}

export function applyTheme(): void {
  document.documentElement.dataset.theme = resolvedTheme();
  // The installed app's status bar takes this color.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--page').trim());
}

/** Keeps the page in the chosen theme. Used once, by the app itself. */
export function useTheme(): void {
  const theme = useSyncExternalStore(subscribe, resolvedTheme);
  useEffect(applyTheme, [theme]);
}
