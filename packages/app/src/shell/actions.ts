import type { Command, Task } from '@todoer/core';
import { client } from '../data/index.ts';
import type { Step } from '../data/index.ts';
import { datable } from '../features.ts';
import { dismissToast, showToast } from '../ui/index.ts';

const toastKey = (step: Step): string => `step-${step.id}`;
let lastToast: { step: Step; message: string } | null = null;

/**
 * Runs a command as one undoable action. With a message it also shows a toast with an Undo button.
 * Every change made by the person goes through here.
 */
export function act(command: Command, message?: string): Step | null {
  const step = client.run(datable(command, client.getState()));
  if (step && message !== undefined) {
    lastToast = { step, message };
    showToast({ message, key: toastKey(step), action: { label: 'Undo', onSelect: () => undoStep(step) } });
  }
  return step;
}

/** For how things are shown, such as folding and layout: saved, but no step for Undo, which is there for the tasks. */
export function adjust(command: Command): void {
  client.run(command, { undoable: false });
}

function undoStep(step: Step, done?: string): void {
  dismissToast(toastKey(step));
  if (!client.undo(step)) showToast({ message: 'This was already changed again', key: 'undo', duration: 4000 });
  else if (done !== undefined) showToast({ message: done, key: 'undo', duration: 4000 });
}

/** Takes back the latest action, for the Z shortcut. */
export function undoLast(): void {
  const step = client.lastStep();
  if (step) undoStep(step, lastToast?.step === step ? `Undone: ${lastToast.message}` : 'Undone');
  else showToast({ message: 'Nothing to undo', key: 'undo', duration: 3000 });
}

/** The checkbox of a task. */
export function toggleTask(task: Task): void {
  if (task.completedAt !== null) act({ type: 'task.reopen', id: task.id }, '1 task reopened');
  else act({ type: 'task.complete', id: task.id }, '1 task completed');
}
