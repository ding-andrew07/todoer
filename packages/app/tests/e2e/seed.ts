/** Invented sample data covering every task feature. Built with core commands, so it is always valid. */
import { addDays, applyPatches, ClockSource, emptyState, execute, parseDue } from '@todoer/core';
import type { Command, Due, Now, Patch, State } from '@todoer/core';

/** Tests run on this Wednesday at 10:00 in New York (see playwright.config.ts). */
export const TEST_NOW: Now = { date: '2026-03-11', time: '10:00' };
export const TEST_ISO = '2026-03-11T14:00:00.000Z';

export interface Seed {
  state: State;
  patches: Patch[];
}

/** Runs commands one after another. Times in the past can be given per command. */
export class SeedBuilder {
  state: State = emptyState();
  readonly patches: Patch[] = [];
  readonly now: Now;
  private readonly nowMs: number;
  private readonly clock: ClockSource;
  private ids = 0;

  constructor(now: Now = TEST_NOW, nowIso: string = TEST_ISO) {
    this.now = now;
    this.nowMs = Date.parse(nowIso);
    // An hour old, so anything the app does afterwards is newer.
    this.clock = new ClockSource('seed', () => this.nowMs - 3_600_000);
  }

  run(command: Command, daysAgo = 0): void {
    const ctx = {
      now: { ...this.now, date: addDays(this.now.date, -daysAgo) },
      nowIso: new Date(this.nowMs - daysAgo * 86_400_000 - 3_600_000).toISOString(),
      clock: this.clock,
      newId: () => `seed-${++this.ids}`,
    };
    const { state, patches } = execute(this.state, command, ctx);
    if (patches.length === 0) throw new Error(`Seed command did nothing: ${JSON.stringify(command)}`);
    this.state = state;
    this.patches.push(...patches);
  }

  /** A date phrase as typed in the app, such as "every friday at 3pm". */
  due(phrase: string): Due {
    const due = parseDue(phrase, this.now);
    if (!due) throw new Error(`Not a date: ${phrase}`);
    return due;
  }

  /** A one-off date some days from now, negative for the past. */
  day(offset: number, time?: string): Due {
    const date = addDays(this.now.date, offset) + (time ? `T${time}` : '');
    return { date, string: date.replace('T', ' '), recurring: false };
  }

  get seed(): Seed {
    return { state: this.state, patches: this.patches };
  }
}

/**
 * About 60 tasks in the Inbox and 6 projects. Ids are readable, so tests can name them: projects
 * "work", "website" (inside work), "home", "study", "trip", "old" (archived), and tasks as below.
 */
export function sampleSeed(now?: Now, nowIso?: string): Seed {
  const b = new SeedBuilder(now, nowIso);
  const add = (id: string, title: string, rest: Omit<Extract<Command, { type: 'task.add' }>, 'type' | 'id' | 'title'> = {}): void =>
    b.run({ type: 'task.add', id, title, ...rest });
  const project = (id: string, name: string, color: string, icon: string, rest: object = {}): void =>
    b.run({ type: 'project.add', id, name, color, icon, ...rest });
  const section = (id: string, projectId: string, name: string): void => b.run({ type: 'section.add', id, projectId, name });

  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  project('work', 'Work', 'blue', 'briefcase', { favorite: true, description: 'Everything for the office' });
  project('website', 'Website relaunch', 'teal', 'laptop', { parentId: 'work', view: { layout: 'board' } });
  project('home', 'Household', 'green', 'house');
  project('study', 'Spanish course', 'orange', 'school_cap', { view: { showCompleted: true } });
  project('trip', 'Trip to Lisbon', 'magenta', '', { view: { layout: 'calendar' } });
  project('old', 'Garden shed 2025', 'taupe', 'checkmark_line_3');

  // Inbox: formatting and plain capture.
  add('note', 'Look into **quarter** _tickets_ and `npm audit`');
  add('link', 'Read [the festival programme](https://example.com/programme)', { description: 'See also https://example.com/map' });
  add('gift', 'Gift idea for Mira', { description: 'She mentioned a pottery class.\nAsk Jonas about the price.' });
  add('long', 'A task with a very long title that does not fit on one line, because someone pasted a whole sentence into it and never went back to shorten it afterwards');
  add('bulbs', 'Buy light bulbs', { priority: 3 });

  // Work: sections, priorities, dates and times.
  section('meetings', 'work', 'Meetings');
  section('reports', 'work', 'Reports');
  section('someday', 'work', 'Someday');
  add('expenses', 'Hand in travel expenses', { projectId: 'work', priority: 1, due: b.day(0), deadline: addDays(b.now.date, 2) });
  add('dentist', 'Call the dentist', { projectId: 'work', due: b.day(0, '15:00'), alerts: [{ id: 'al-1', type: 'relative', minutesBefore: 30 }] });
  add('badge', 'Renew building badge', { projectId: 'work', due: b.day(-3) });
  add('invoice', 'Chase unpaid invoice', { projectId: 'work', priority: 2, due: b.day(-1, '09:00') });
  add('standup', 'Team standup', {
    sectionId: 'meetings', due: b.due('every weekday at 9:30am'), alerts: [{ id: 'al-2', type: 'relative', minutesBefore: 10 }],
  });
  add('review', 'Quarterly review', { sectionId: 'meetings', priority: 1, due: b.day(1, '14:00') });
  add('review-slides', 'Draft slides', { parentId: 'review', priority: 2, due: b.day(0) });
  add('review-room', 'Book a room', { parentId: 'review' });
  add('review-numbers', 'Collect numbers', { parentId: 'review' });
  add('review-sales', 'Sales figures', { parentId: 'review-numbers' });
  add('review-costs', 'Cost overview', { parentId: 'review-numbers' });
  add('oneonone', 'One-on-one with Priya', { sectionId: 'meetings', due: b.due('every other thursday at 11am') });
  add('monthly', 'Monthly report', { sectionId: 'reports', priority: 2, due: b.due('every month') });
  add('timesheet', 'Fill in timesheet', { sectionId: 'reports', due: b.due('every friday') });
  add('survey', 'Summarize customer survey', { sectionId: 'reports', deadline: addDays(b.now.date, 6), priority: 3 });
  add('archive-mail', 'Tidy the shared mailbox', { sectionId: 'someday', priority: 4 });
  add('course', 'Look for a presentation course', { sectionId: 'someday' });

  // Website: a board.
  section('todo', 'website', 'To do');
  section('doing', 'website', 'In progress');
  section('done', 'website', 'Ready to publish');
  add('logo', 'Collect logo files', { projectId: 'website' });
  add('texts', 'Rewrite the about page', { sectionId: 'todo', priority: 2, due: b.day(5) });
  add('photos', 'Pick team photos', { sectionId: 'todo', description: 'Landscape format only' });
  add('contrast', 'Check color contrast', { sectionId: 'todo', priority: 3 });
  add('forms', 'Test the contact form', { sectionId: 'doing', priority: 1, due: b.day(0) });
  add('forms-spam', 'Try the spam filter', { parentId: 'forms' });
  add('redirects', 'List old addresses to redirect', { sectionId: 'doing', deadline: addDays(b.now.date, 9) });
  add('imprint', 'Update the legal notice', { sectionId: 'done' });

  // Household: repeating tasks and reminders.
  section('kitchen', 'home', 'Kitchen');
  section('garden', 'home', 'Garden');
  add('plants', 'Water the plants', { projectId: 'home', due: b.due('every 3 days') });
  add('bins', 'Put out the bins', { projectId: 'home', due: b.due('every tuesday at 7pm') });
  add('filter', 'Change the water filter', { sectionId: 'kitchen', due: b.due('every! 2 months') });
  add('oven', 'Clean the oven', { sectionId: 'kitchen', priority: 3, due: b.day(-8) });
  add('knives', 'Sharpen the knives', { sectionId: 'kitchen' });
  add('tomatoes', 'Sow tomatoes', { sectionId: 'garden', due: b.day(3) });
  add('hedge', 'Trim the hedge', { sectionId: 'garden', due: b.day(12) });
  add('passport', 'Passport expires in autumn', { projectId: 'home', reminder: true, due: b.day(-20) });
  add('neighbor', 'Return the ladder to Tom', { projectId: 'home', reminder: true });
  add('warranty', 'Boiler warranty ends in May', { projectId: 'home', reminder: true, due: b.day(50) });

  // Study: finished work stays visible here.
  add('vocab', 'Learn 20 new words', { projectId: 'study', due: b.due('every day'), priority: 2 });
  add('chapter4', 'Work through chapter 4', { projectId: 'study', due: b.day(2) });
  add('chapter4-a', 'Exercises 1 to 5', { parentId: 'chapter4' });
  add('chapter4-b', 'Exercises 6 to 9', { parentId: 'chapter4' });
  add('chapter3', 'Work through chapter 3', { projectId: 'study' });
  add('essay', 'Write a short essay', { projectId: 'study', deadline: addDays(b.now.date, 14), priority: 1 });

  // Trip: many dated tasks, some on one day.
  add('flight', 'Check in for the flight', {
    projectId: 'trip', priority: 1, due: b.day(16, '08:00'), alerts: [{ id: 'al-3', type: 'absolute', at: `${addDays(b.now.date, 15)}T20:00` }],
  });
  add('hotel', 'Confirm the hotel', { projectId: 'trip', due: b.day(9), deadline: addDays(b.now.date, 10) });
  add('pack', 'Pack', { projectId: 'trip', due: b.day(15) });
  add('pack-charger', 'Chargers and adapter', { parentId: 'pack' });
  add('pack-shoes', 'Good shoes', { parentId: 'pack' });
  add('tram', 'Ride tram 28', { projectId: 'trip', due: b.day(17, '10:00') });
  add('market', 'Visit the flea market', { projectId: 'trip', due: b.day(17, '13:00') });
  add('dinner', 'Dinner by the river', { projectId: 'trip', due: b.day(17, '19:30') });
  add('museum', 'Tile museum', { projectId: 'trip', due: b.day(17) });

  add('paint', 'Paint the shed', { projectId: 'old', due: b.day(-200) });

  // History: finished tasks and occurrences on several days.
  b.run({ type: 'task.complete', id: 'review-sales' }, 1);
  b.run({ type: 'task.complete', id: 'chapter4-a' }, 1);
  b.run({ type: 'task.complete', id: 'chapter3' }, 4);
  for (const daysAgo of [3, 2, 1]) b.run({ type: 'task.complete', id: 'vocab' }, daysAgo);
  b.run({ type: 'task.update', id: 'chapter4', fields: { collapsed: true } });
  b.run({ type: 'section.update', id: 'someday', fields: { collapsed: true } });
  b.run({ type: 'project.archive', id: 'old' });
  return b.seed;
}

/** Just the Inbox. */
export function emptySeed(): Seed {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Uncategorized', isInbox: true });
  return b.seed;
}

export function seedOf(patches: readonly Patch[]): Seed {
  return { state: applyPatches(emptyState(), patches), patches: [...patches] };
}
