import type { Command, State, Task } from '@todoer/core';

/**
 * Reminders: tasks kept on Home without a date until they are done. Turned off for now. True brings all of it back,
 * with the tests for it. Core, the server and the Markdown files know reminders either way.
 */
export const REMINDERS: boolean = false;

/** While reminders are off, a task marked as one, such as in a Markdown file, looks and works like any other. */
export const isReminder = (task: Pick<Task, 'reminder'>): boolean => REMINDERS && task.reminder;

/** Core gives no date to a task marked as a reminder. While they are off, picking a date takes the mark away first. */
export function datable(command: Command, state: State): Command {
  if (REMINDERS) return command;
  if (command.type === 'batch') return { type: 'batch', commands: command.commands.map((c) => datable(c, state)) };
  if (command.type !== 'task.update' || !command.fields.due || !state.tasks.get(command.id)?.reminder) return command;
  return { type: 'batch', commands: [{ type: 'task.setReminder', id: command.id, reminder: false }, command] };
}
