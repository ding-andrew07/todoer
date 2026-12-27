/**
 * Keeps sheets above the keyboard of a phone. Chrome shrinks the page by itself (interactive-widget in
 * index.html); other browsers lay the keyboard over it, and tell only through visualViewport.
 */

/** Smaller differences are the address bar coming and going. */
const MIN_HEIGHT = 80;
let height = 0;

/** How much of the page's lower end is covered. */
export const keyboardHeight = (): number => height;

export function watchKeyboard(): void {
  const view = window.visualViewport;
  if (!view) return;
  const update = (): void => {
    const covered = Math.round(window.innerHeight - view.height - view.offsetTop);
    // Zooming in with two fingers also makes the visible part smaller.
    const next = Math.abs(view.scale - 1) < 0.01 && covered >= MIN_HEIGHT ? covered : 0;
    if (next === height) return;
    height = next;
    document.documentElement.style.setProperty('--keyboard', `${height}px`);
    // Things placed by script follow the window.
    window.dispatchEvent(new Event('resize'));
    document.activeElement?.scrollIntoView({ block: 'nearest' });
  };
  view.addEventListener('resize', update);
  view.addEventListener('scroll', update);
}
