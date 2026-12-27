import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { PanelLeft } from 'lucide-react';
import { updateSettings, useSettings } from '../data/settings.ts';
import { cx, IconButton, useIsPhone } from '../ui/index.ts';
import { keysFor } from './shortcut-catalog.ts';
import { SyncBadge } from './SyncBadge.tsx';
import css from './Screen.module.css';

interface ScreenProps {
  title: string;
  /** Replaces the plain heading, for a title that can be edited in place. Keep an h1 in it. */
  heading?: ReactNode;
  /** Shown before the title in the top bar, such as "Projects /". */
  breadcrumb?: ReactNode;
  /** Buttons at the right of the top bar. */
  actions?: ReactNode;
  /** Calendar and board use the whole width; lists are a centered 800px column. */
  wide?: boolean;
  children: ReactNode;
}

/** The frame of every screen: top bar, title and scrolling content. */
export function Screen({ title, heading, breadcrumb, actions, wide = false, children }: ScreenProps): ReactNode {
  const { sidebarOpen } = useSettings();
  const phone = useIsPhone();
  const scroller = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    document.title = `${title} - Todoer`;
  }, [title]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([seen]) => setScrolled(seen !== undefined && !seen.isIntersecting),
      { root: scroller.current },
    );
    observer.observe(titleRef.current!);
    return () => observer.disconnect();
  }, []);

  // Nothing to press up there: then it only shows the title, once that has scrolled away.
  const bare = phone && !actions && !breadcrumb;
  return (
    <div className={css.screen}>
      <header className={cx(css.bar, bare && css.bare, scrolled && css.scrolled)}>
        {!phone && !sidebarOpen && (
          <IconButton label="Open sidebar" shortcut={keysFor('app.sidebar')} onClick={() => updateSettings({ sidebarOpen: true })}>
            <PanelLeft size={20} />
          </IconButton>
        )}
        <div className={css.crumb}>
          {breadcrumb}
          {/* Repeats the heading below, so screen readers skip it. */}
          {scrolled && <span className={css.barTitle} aria-hidden="true">{title}</span>}
        </div>
        <div className={css.actions}>{actions}</div>
      </header>
      {phone && <SyncBadge quiet />}
      <div ref={scroller} className={css.scroller}>
        <div className={cx(css.content, wide && css.wide)}>
          <div ref={titleRef} className={css.title}>{heading ?? <h1>{title}</h1>}</div>
          {children}
        </div>
      </div>
    </div>
  );
}
