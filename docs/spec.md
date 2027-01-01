# Todoer feature spec

Observed in Todoist on 2026-12-25 using a throwaway project. Behavior and layout are matched by observation; all code, icons and names are our own.
`[x]` = built and checked against Todoist, by a test or by looking at the running app. Leave `[ ]` until then.

## Not in scope
Labels, filters, comments, durations, sharing, AI, templates, extensions, locations, table view.

## Shell
- [x] Dark theme by default (page #1f1f1f, sidebar #262626, 14px text), plus light and follow-system
- [x] Sidebar ~225px: collapse button, search, Add task, Home, Calendar, Projects; open-task counts on the right; user/settings at the bottom
- [x] Every task has a project (Todoer's own choice): the Inbox is called Uncategorized, keeps its icon and is first under Projects, hidden while it has no open tasks. An Inbox still named "Inbox" is renamed
- [x] No shortcuts button in the sidebar; `?` lists the shortcuts
- [x] Project icon and color, nesting, favorites, drag to reorder, right-click menu
- [x] Undo toast at bottom right ("1 task completed / Undo"); Z and Ctrl+Z undo
- [x] Undo restores the original position (Todoist moves the task to the bottom; ours is deliberately better)

## Task row
- [x] Round checkbox colored by priority: p1 red, p2 orange, p3 blue, p4 grey
- [x] Title renders inline Markdown (bold, italic, code, links); first description line in grey below
- [x] Meta line: due date (today green, tomorrow orange, overdue red, this week purple, later grey), repeat icon, alert icon, deadline ("In 6 days", with a time "In 6 days, 3:00 PM"; red once passed), subtask count "0/2"
- [x] Hover: drag handle on the left; edit, date, more on the right
- [x] The subtask count is a button that slides the subtasks open and shut, in lists and in board cards, which show their subtasks (Todoer's own choice). On Home and in the Calendar list they are shut at first
- [x] A button next to the name of each section, in lists, on boards and for the groups on Home, collapses or expands all its subtasks (Todoer's own choice)
- [x] Subtasks indented and collapsible; completing a parent completes its subtasks
- [x] Right-click menu: add above/below, edit, date row (today, tomorrow, next week, more), priority row, Deadline on or off, alerts, move to, duplicate, copy link, delete
- [x] Ctrl+click or X selects several; bottom toolbar offers date, move, priority, complete, delete

## Task details (dialog)
- [x] Header with project path, previous/next, more, close
- [x] Left: checkbox, title, description, subtasks, add subtask. Right: project, date, Deadline toggle, priority, alerts. Dates and times typed into the title set the date

## Quick Add (Q) and inline editor
- [x] Highlights recognized text as you type: dates, p1-p4 or !!1-!!4 (the latter also in the title of an open task), #Project, /Section, !alert, {deadline} (a day, with or without a time). The latest date counts, and a time alone goes to the day already set
- [x] A task has one date. The Deadline toggle, off for new tasks, makes it a deadline; typed dates then set that. Repeating tasks cannot be deadlines
- [x] Chips for project, date, priority, alert, each removable; clicking a highlight un-recognizes it
- [x] Timed tasks get a default alert 30 minutes before
- [x] Several pasted lines can become a task each, in one step for Undo (Todoer asks; "As one task" joins them as before). List marks are left out, words such as dates count per line, and the chips apply to all
- [x] Closing with text asks "Discard unsaved changes?" in-app
- [x] A click elsewhere closes the empty editor for a new task or section; one with text stays
- [x] Date picker: text field, Today, Tomorrow, Next week, Postpone (repeating), No date, month grid with dots on busy days, time, repeat

## Home (replaces Today)
- [x] Due today, by priority, showing project at the right. Drag to reorder within the same priority, in Missed too; this order belongs to Home and leaves the projects alone. Tasks not arranged yet come after those that are, in project order (Missed: oldest first)
- [x] Due today: also deadlines of today
- [x] Missed: overdue tasks and passed deadlines; actions Move to today, Pick a date; whole-group versions too
- [x] Upcoming: the next 5 tasks by deadline, closest first; a menu shows 10, 20, 50 or all instead, remembered per device. Tasks can also be in another group. They cannot be completed from here, only from the other groups, Calendar, their project or the task dialog; a dot in the priority color stands in for the checkbox
- [x] Time to reach out: a line with the people whose keep-in-touch time has passed, those waiting longest first. Only there when there are any; can be turned off per device (Todoer's own)
- [ ] Reminders, built but turned off since 2026-12-27 (`REMINDERS` in `packages/app/src/features.ts`), with Keep as reminder in the menu, the task dialog, Quick Add and Missed: tasks flagged as reminders; stay until done; no date (turning a task into one removes it), but deadlines, which show in Calendar; drag to reorder
- [x] Home count in the sidebar = due today + missed (reminders excluded)

## Calendar (called Upcoming until 2026-12-27, and still in the code)
- [x] Month calendar is the default (what the user has set); also week and list by day
- [ ] Task pills colored by priority, time, repeat/alert icons, deadline entries, "N more"
  - Partly: in narrow columns, such as a month at 1280 px, the repeat and alert icons are left out and only told in the tooltip.
- [x] The week by the hour (Todoer's own): tasks with a time lie in the hours, those too close beside each other, all others above. A drag sets the day and the time in steps of 15 minutes, a click on an empty hour adds a task there. Touch screens keep the days as lists
- [x] Previous / Today / next; drag a task to another day to reschedule
- [x] The month view has no pages (Todoer's own choice): it begins with the week of today and scrolls on week by week, back as well. A stepped line, the name of the month and a lighter shade show where months begin. Holding a dragged task at the bottom or top edge scrolls along

## Projects
- [x] List and board layouts, plus calendar; sections collapse, reorder, rename, move, duplicate, archive, delete
- [x] Board sections can be made wider or narrower: one by dragging its right edge (double click resets it), all in the Display menu. Kept per project on each device
- [x] On a board, a card let go on the middle of another card, or of a subtask in it, becomes its subtask (Todoer's own choice). The card under the pointer is highlighted; between cards a line shows the new place. Not for people
- [x] Board sections can be put below each other in one column, by dragging or from the section menu. Kept per project on each device; phones show one section per column
- [x] A board shows the "(No Section)" column only while it has tasks, or when the project has no sections (Todoer's own choice)
- [x] Display menu: layout, show completed, group by, sort by, filter by date/deadline/priority
- [x] Project edit dialog: name (120 max), description, parent, color, icon, layout, favorite; archive and delete

## People (Todoer's own)
- [x] A section can be used for people (section menu). Its top-level tasks are then people: initials instead of a checkbox, never completed, not counted in the sidebar
- [x] Cards show the last contact and how long ago, and "Time to reach out" once the keep-in-touch time (1, 3 or 6 months, off by default) has passed. Home has one line about it
- [x] The toggle on a card or row folds one timeline: next steps first, then the past contacts, newest first (the latest 5, "N earlier" for the rest). A click on it opens the person
- [x] A person's page: About, Next time (ordinary tasks), and a timeline of contacts with date, type (Met, Call, Message) and note, newest first; edit, delete, undo
- [x] Log contact on that page, on the card and in its menu, with an optional next step in Quick Add's wording
- [x] Next steps name their person on Home, in Calendar and in search; search finds timeline notes
- [x] `People.md` in the Markdown folder, for reading only

## Search (Ctrl+K)
- [x] Recently viewed, go-to commands with their shortcuts, tasks, projects, sections, descriptions, completed tasks

## Recently deleted (Todoer's own)
- [x] Every deleted task, section and project, by day, newest first, each with a Restore button that also brings back what was deleted with it. Opened from the bottom of the sidebar or by search

## Completed and stats
- [x] Completed history by day; daily and weekly goals with streaks
- [x] A square per day for the last year, brighter the more tasks were finished, on the Completed page

## Alerts
- [x] Windows notifications and Android push; before the due time, before the deadline (Todoer's own; moves along with it) or at a fixed time

## Phone and sync
- [x] An edit in the window, on the phone or in the Markdown folder reaches the others within seconds (`packages/desktop/tests/chain.e2e.ts`)
- [x] Offline everywhere with conflicting edits: all copies end up equal, one finished occurrence is logged once, and a task moved out of a project or section that another device deletes is kept
- [x] A PC with an imported Inbox and a phone with its own one end up with one Inbox and all tasks
- [x] Installed on a real Android phone, alerts included
- [x] Private server in the cloud behind HTTPS

## Shortcuts
Q add · A/Shift+A add at bottom/top · Enter open · E complete · Ctrl+E edit · T date · Shift+T no date · D deadline on or off · Y priority · 1-4 in the priority menu · V move · X select · Ctrl+A all · J/K or arrows focus · Ctrl+] / Ctrl+[ indent · Shift+E collapse · Shift+Delete delete · S add section · Alt+P add project · Shift+V layout · M sidebar · G then H/I/U/P go to Home/Inbox/Calendar/project · Ctrl+K search · ? shortcuts · Z undo · Esc dismiss · Shift+Left/Right previous/next period

## Dates
Ground truth: `tests/fixtures/todoist-dates.json` (168 phrases) and `tests/fixtures/todoist-completions.json`.
- `next monday` is the Monday of the week after next Monday (Dec 25 -> Jan 4); `monday` is the coming one.
- `every 2nd friday` and `every 2 fridays` are the 2nd Friday of the month; `every other friday` is fortnightly.
- `every 3rd day` is the 3rd of the month; `every 3 days` is an interval.
- Completing a late interval task (`every 3 days`, `every month`) counts from today, for `every` and `every!` alike. Weekday patterns go to the next match after today; `every other friday` keeps its fortnightly rhythm.
- Known deliberate differences: a bare `15` or `32nd` is not read as a date; `every feb 29` is accepted; `today at 1am` once past stays today.
