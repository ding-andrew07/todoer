import { useEffect } from 'react';
import { isReminder } from '../features.ts';
import { isDragging } from './drag-state.ts';
import type { ListHandle } from './lists.ts';
import { live, pickDeadline, pickDue, toggleComplete } from './task-actions.ts';

const START = 12;
const TRIGGER = 80;

/** Touch screens: swiping a row right completes the task (not in a list that is only to look at), left picks a date. The rows allow only vertical panning (touch-action). */
export function useSwipe(list: ListHandle, enabled: boolean): void {
  useEffect(() => {
    const element = list.element;
    if (!enabled || !element) return;
    let swipe: { row: HTMLElement; slide: HTMLElement; x: number; y: number; dx: number; on: boolean } | null = null;
    const reset = (): void => {
      if (swipe) {
        swipe.slide.style.translate = '';
        delete swipe.row.dataset.swipe;
      }
      swipe = null;
    };
    const onStart = (event: TouchEvent): void => {
      reset();
      const row = (event.target as Element).closest<HTMLElement>('[data-task-id]:not([data-leaving])');
      const slide = row?.firstElementChild as HTMLElement | null | undefined;
      const touch = event.touches[0];
      if (!row || !slide || !touch || event.touches.length > 1) return;
      swipe = { row, slide, x: touch.clientX, y: touch.clientY, dx: 0, on: false };
    };
    const onMove = (event: TouchEvent): void => {
      const touch = event.touches[0];
      if (!swipe || !touch) return;
      const moved = touch.clientX - swipe.x;
      const dx = list.options.lookOnly ? Math.min(moved, 0) : moved;
      const dy = touch.clientY - swipe.y;
      if (isDragging() || (!swipe.on && Math.abs(dy) > START && Math.abs(dy) > Math.abs(dx))) return reset();
      if (!swipe.on && Math.abs(dx) < START) return;
      // Otherwise the browser sees a fling as well, and spends the next tap on stopping it.
      event.preventDefault();
      Object.assign(swipe, { on: true, dx });
      swipe.slide.style.translate = `${dx}px 0`;
      swipe.row.dataset.swipe = dx > 0 ? 'complete' : 'date';
    };
    const onEnd = (): void => {
      const done = swipe;
      reset();
      if (!done?.on || Math.abs(done.dx) < TRIGGER) return;
      const tasks = live([done.row.dataset.taskId!]);
      if (done.dx > 0) toggleComplete(tasks);
      // Reminders have no date.
      else if (tasks[0] && isReminder(tasks[0])) pickDeadline(done.row, tasks);
      else pickDue(done.row, tasks);
    };
    element.addEventListener('touchstart', onStart, { passive: true });
    element.addEventListener('touchmove', onMove, { passive: false });
    element.addEventListener('touchend', onEnd);
    element.addEventListener('touchcancel', reset);
    return () => {
      reset();
      element.removeEventListener('touchstart', onStart);
      element.removeEventListener('touchmove', onMove);
      element.removeEventListener('touchend', onEnd);
      element.removeEventListener('touchcancel', reset);
    };
  }, [list, enabled]);
}
