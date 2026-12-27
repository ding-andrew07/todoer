import { useSyncExternalStore } from 'react';

function mediaHook(query: string): () => boolean {
  const media = (): MediaQueryList => window.matchMedia(query);
  const subscribe = (listener: () => void): (() => void) => {
    const m = media();
    m.addEventListener('change', listener);
    return () => m.removeEventListener('change', listener);
  };
  return () => useSyncExternalStore(subscribe, () => media().matches);
}

/** The phone layout: drawer, bottom bar, sheets. The same width is used in the CSS files. */
export const useIsPhone = mediaHook('(max-width: 639px)');
/** No mouse, so nothing may depend on hovering. */
export const useIsTouch = mediaHook('(hover: none)');
