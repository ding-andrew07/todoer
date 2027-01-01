# Task files: guide for AI agents

Each project is one Markdown file holding its **open** tasks. Edit the file and save it; the app applies what you changed. Afterwards the app rewrites the file in its standard form.

```markdown
---
id: "p7f3"
name: "Home"
---

- [ ] Pay rent (p1) (due: every month on the 1st | next: 2027-01-01) (alert: 1d) <!-- t:k2m9 -->
- [ ] Plan trip (deadline: 2027-02-15) <!-- t:x81c -->
  > Compare trains and flights.
  > Budget: 400
  - [ ] Book hotel (due: 2027-01-05T14:30) (alert: 30m) <!-- t:q0z4 -->

## Garden <!-- s:h5d1 -->

- [ ] Order seeds (p3) <!-- t:v6t2 -->
```

In the task folder, the front matter has one more line, such as `rev: 3f9c02d7a1be`. It says which version of the file you edited, so changes made in the app meanwhile are kept. Leave it as it is; the app writes a new one after you save. When it is missing or unknown, your edits are applied but nothing is deleted.

## Lines

| Line | Form |
|---|---|
| Task | `- [ ] Title details <!-- t:id -->` |
| Subtask | A task indented 2 spaces more than its parent |
| Description | `> text` lines directly below the task, indented 2 spaces more than it |
| Section | `## Name <!-- s:id -->`; tasks above the first heading have no section |

Nothing else is allowed: no other headings, plain bullets, loose text or comments. A title stays on one line.

## Details

Written after the title, each with a space before it, in any order. Nothing but details and the id may follow the title.

| Detail | Meaning |
|---|---|
| `(p1)` `(p2)` `(p3)` | Priority, p1 is highest. None means p4. |
| `(due: 2026-12-31)` `(due: 2026-12-31T15:00)` | Due date, or date and time (24 h, on this computer's clock) |
| `(due: tomorrow at 9am)` | Phrases work when writing. The app replaces them with the date. |
| `(due: every friday at 3pm)` | Repeating rule, see below |
| `(deadline: 2026-12-31)` | Deadline, only as YYYY-MM-DD or, with a time, YYYY-MM-DDTHH:MM. Use it instead of `due`: a task with both on the same day keeps only the deadline |
| `(alert: 30m)` `(alert: 2h)` `(alert: 1d)` | Alert that long before the due time. Repeat for several alerts. |
| `(alert: 1d before deadline)` | Alert that long before the deadline. A deadline without a time counts from 9:00 |
| `(alert: 2026-12-31T09:00)` | Alert at a fixed time |
| `(reminder)` | Turned off in the app for now, so do not add it: it removes the due date of a task. Where it is already, it can stay; take it out to give the task a due date. |

The app adds the next occurrence to a repeating rule. Leave `next:` out when writing a new rule:

    (due: every friday at 3pm | next: 2027-01-01T15:00)

All times are exact moments shown on this computer's clock. In another time zone the app rewrites the files with the time there. The text of a repeating rule stays as it was written and goes by the clock of the zone it was made in, so its `next:` can show another time than the rule.

## How to

| To | Do |
|---|---|
| Add a task | Write a line **without** an id comment: `- [ ] Buy milk (due: tomorrow)` |
| Complete a task | Change `[ ]` to `[x]`. The line then disappears; a repeating task stays with its next date. |
| Edit | Change the title, details or description and keep the id comment |
| Move | Move the line, with its description and subtasks, to its new place, also under another heading or parent |
| Move to another project | Cut the line from one file and paste it into the other, id included. Save both files together. |
| Change a repeating rule | Change the rule text; `next:` is then worked out again |
| Postpone one occurrence | Change only `next:` |
| Delete a task | Remove its line, description and subtasks. To finish a task, check it instead. |
| Add a section | Write `## Name` without an id comment |
| Delete a section | Remove its heading and tasks. If you remove only the heading, the tasks join the section above. |
| Rename a project | Change `name` in the front matter |

In a section for people, such as "Network", each top-level task is a person and its subtasks are what to do next time. A person is never finished: `[x]` on one is not applied. Their timeline is not in the project's file.

Creating and deleting whole projects is done in the app, not by adding or deleting files.

## Ids

- Never invent, change or reuse an id. An unknown id is an error.
- A copied line that still has its id becomes a new task; the original is kept.
- Never change the `id` or `rev` in the front matter.

## Text that looks like a detail

Put one backslash in front to keep it in the title: `- [ ] Read section \(p1) again`. The same goes for `\(due: ...)`, `\(deadline: ...)`, `\(alert: ...)`, `\(reminder)` and `\<!--`. Other parentheses and backslashes need nothing: `Buy milk (2 litres)`, `Open C:\new`.

`&#10;` in a title is a line break and other `&#number;` codes are special characters. Leave them as they are.

## Safety rules

- Lines with an error are reported with their line number and not applied, nor are lines nested below them. Correct lines are still applied.
- While any line has an error, removed lines are **not** deleted.
- A description with an unreadable line is not applied; the old one is kept.
- End the file with a line break. If it stops halfway through a line, or without a line break and with its last lines missing, it is taken for a half-written file: the cut line is not used and nothing is deleted.
- An edit that deletes more than 5 tasks and over 30% of the file is not applied until the user confirms it.
- Only what you changed is applied. Changes made in the app meanwhile are kept, and a task changed there is not deleted by removing its line.
- Read the file again before each edit, change only the lines you need, and never regenerate it from memory.
