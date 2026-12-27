/**
 * The back button of a phone closes the top sheet, menu or dialog before it leaves a screen.
 *
 * While something is open on a touch screen, one extra history entry with the same address, the guard,
 * lies on top. Going back takes it away and closes one thing. Closing in another way takes it away too.
 */

type State = Record<string, unknown> | null;
const guarded = (): boolean => (history.state as State)?.guard === true;

let open: (() => void)[] = [];
/** The app itself is going back, to take the guard away. */
let leaving = false;
let queue: (() => void)[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

const isTouch = (): boolean => window.matchMedia('(hover: none)').matches;

/** Has the back button call `close` until the returned function is called. The latest one goes first. */
export function onBack(close: () => void): () => void {
  open = [...open, close];
  update();
  return () => {
    open = open.filter((c) => c !== close);
    update();
  };
}

function update(): void {
  clearTimeout(timer);
  if (leaving) return;
  if (open.length > 0 && !guarded()) {
    if (isTouch()) history.pushState({ ...(history.state as State), guard: true }, '');
  } else if (open.length === 0 && guarded()) {
    // Not at once: often the next sheet opens right after, and can use the same entry.
    timer = setTimeout(() => { if (open.length === 0 && guarded()) leave(); }, 50);
  }
}

function leave(): void {
  leaving = true;
  history.back();
}

function onPopState(): void {
  if (leaving) {
    leaving = false;
    const waiting = queue;
    queue = [];
    for (const run of waiting) run();
  } else if (!guarded()) open.at(-1)?.();
  // What was closed is only gone after React has drawn, and a question may have come in its place.
  clearTimeout(timer);
  timer = setTimeout(update);
}

/** Runs something that changes the history, after taking the guard away. At once when there is none. */
export function withoutGuard(run: () => void): void {
  if (!leaving && !guarded()) return run();
  queue.push(run);
  clearTimeout(timer);
  if (!leaving) leave();
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', onPopState);
  // Left over when the page was reloaded with something open.
  if (guarded()) update();
}
