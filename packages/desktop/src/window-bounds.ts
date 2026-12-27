export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedWindow extends Rect {
  maximized: boolean;
}

export const DEFAULT_SIZE = { width: 1280, height: 800 };
export const MIN_SIZE = { width: 380, height: 480 };

/** Where to open the window. A position is only used while enough of the title bar is on a screen to grab it. */
export function fitWindow(saved: SavedWindow | null, screens: readonly Rect[]): { width: number; height: number; x?: number; y?: number } {
  const numbers = saved ? [saved.x, saved.y, saved.width, saved.height] : [];
  if (!saved || !numbers.every(Number.isFinite)) return { ...DEFAULT_SIZE };
  const visible = screens.find((s) => {
    const across = Math.min(saved.x + saved.width, s.x + s.width) - Math.max(saved.x, s.x);
    return across >= 100 && saved.y >= s.y - 10 && saved.y <= s.y + s.height - 40;
  });
  const size = {
    width: Math.max(MIN_SIZE.width, Math.min(saved.width, visible?.width ?? DEFAULT_SIZE.width)),
    height: Math.max(MIN_SIZE.height, Math.min(saved.height, visible?.height ?? DEFAULT_SIZE.height)),
  };
  return visible ? { ...size, x: saved.x, y: saved.y } : size;
}
