import type { Page } from '@playwright/test';

/**
 * Controls on screen that a finger can miss: it looks how far from the middle of each one a touch
 * still lands on it. Returns "name WxH" for everything smaller than 44 px in a direction.
 */
export function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const NEED = 44;
    const controls = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [role="switch"]')];
    const top = [...document.querySelectorAll('[aria-modal="true"], [role="menu"], [role="dialog"]')].at(-1);
    const small: string[] = [];
    const covers = [...document.querySelectorAll('nav[aria-label="Main"], main ~ button')].map((e) => e.getBoundingClientRect());
    const inside = (control: HTMLElement, { left, right, top: y, bottom }: DOMRect): boolean => {
      if (top) covers.length = 0;
      if (covers.some((c) => !control.closest('nav, main ~ button') && right + 8 > c.left && left - 8 < c.right && bottom + 14 > c.top && y - 14 < c.bottom)) return false;
      for (let e = control.parentElement; e; e = e.parentElement) {
        if (getComputedStyle(e).overflowY === 'visible') continue;
        const box = e.getBoundingClientRect();
        if (e.scrollHeight > e.clientHeight && (y - 14 < box.top || bottom + 14 > box.bottom)) return false;
        if (e.scrollWidth > e.clientWidth && (left - 14 < box.left || right + 14 > box.right)) return false;
      }
      return true;
    };
    for (const control of controls) {
      if (top && !top.contains(control)) continue;
      const box = control.getBoundingClientRect();
      if (box.width === 0 || control.closest('[aria-hidden="true"], [inert]') || control.matches(':disabled')) continue;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const hits = (dx: number, dy: number): boolean => {
        const hit = document.elementFromPoint(x + dx, y + dy);
        const owner = hit?.closest('button, a[href], input, select, textarea, label');
        return hit !== null && (control.contains(hit) || (owner instanceof HTMLLabelElement && owner.control === control));
      };
      // Covered or out of sight in part: scrolling brings it out.
      if (!hits(0, 0) || !inside(control, box)) continue;
      const reach = (dx: number, dy: number): number => {
        let n = 0;
        while (n < NEED && hits(dx * (n + 1), dy * (n + 1))) n++;
        return n;
      };
      const width = reach(1, 0) + reach(-1, 0) + 1;
      const height = reach(0, 1) + reach(0, -1) + 1;
      if (width < NEED - 1 || height < NEED - 1) {
        small.push(`${(control.getAttribute('aria-label') ?? control.textContent ?? '').slice(0, 40) || control.tagName} ${width}x${height}`);
      }
    }
    return small;
  });
}
