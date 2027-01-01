# UI guide

Layout notes from observing Todoist at 1280x746 in its dark theme. Match the arrangement and density; use our own code, icons (lucide) and name.

## Colors (dark)
Page #1f1f1f · sidebar #262626 · menus and dialogs #282828 with 1px #3d3d3d border, radius 10, soft shadow · text #fff, secondary #ccc, faint #808080 · row divider #3d3d3d · hover rgba(255,255,255,.05) · accent (add, active, primary button) coral: text #e26a60, button #d1453b · active sidebar row dark red #472525 with coral text · selected row #28384a.
Priority: p1 #ff7066, p2 #ff9a14, p3 #5297ff, p4 #999 (ring 2px, ~18px, tinted fill for p1-p3). Dates: today #25b84c, tomorrow #ff9a14, this week #a970ff, later #999, overdue #ff7066, deadline #a970ff.
Light theme: page #fff, sidebar #fcfaf8, text #202020, divider #eee, same hues darkened for contrast (4.5:1 for text).

## Type
System UI font. Body 14/20. Page title 26 bold. Section heading 14 bold. Meta line 12. Sidebar rows 14, headings 14 semibold #ccc.

## Shell
- Sidebar 225px, padding 12. Top row: collapse icon left, search icon right. Then "Add task" (coral, filled plus). Then Home, Calendar, each a 34px row: 20px icon, label, right-aligned faint count (Home's count coral). "Projects" heading, then Uncategorized (the Inbox) unless it is empty, then the other projects with colored icon and count. Bottom: Settings, then icons for Completed and Recently deleted.
- Content: top bar 56px with breadcrumb left ("Projects /") and Display and more buttons right; the title moves into the bar once scrolled. List column 800px wide, centered.
- Calendar and board use the full content width.

## Task row
Checkbox at the column's left edge, title 27px in. The checkbox is a ring. Reminders (turned off for now, see `packages/app/src/features.ts`) look like pinned notes everywhere in the app: a pin on a rounded square instead of the ring, on a teal panel (#4fc1b6 at 11%) instead of a line below. One line = 43px tall; with a meta line = 58px. 1px divider under each row. Drag handle appears 30px left of the checkbox on hover, the collapse chevron sits in the same gutter for parents. Hover actions at the right: edit, date, more. Subtasks indent 28px. Description preview is one line, secondary color. In Home, the project name and icon sit at the right of the meta line.
Section heading: chevron in the gutter, bold name, faint count, button to collapse or expand all subtasks (only when there are any), more button right, divider below; 60px gap above. "Add task" row (coral plus, faint text) ends each group.

## Menus and dialogs
- Task menu 248px wide, 32px items with icon left and shortcut right, grouped by dividers: Add above, Add below | Edit | Date: row of icon buttons (today, tomorrow, next week, more) | Priority: row of 4 flags | Deadline (on or off), Alerts, Keep as reminder | Move to, Duplicate, Copy link | Delete (red).
- Date picker 250px: text field; Today, Tomorrow, Next week, Postpone (repeating only), No date, each with its weekday or date at the right; month grid (Sunday first) with a dot under busy days, selected day a filled coral circle; Time and Repeat buttons.
- Quick Add 580px, near the top of the page: 16px title input with recognized words highlighted dark red; chip row (plus menu, project, date, priority, alert, each with x); cancel x and coral submit arrow.
- Task dialog 864x618: header with project, up/down, more, close; left column title 20 bold, description, subtasks; right column 260px on #282828 with Project, Date (or Deadline), Deadline switch, Priority, Alerts, Reminder, separated by dividers. Reminders have no Date, here and in the menu.
- Toast: bottom right, #3d3d3d, message, coral Undo, close; 10 seconds.
- Selection toolbar: bottom center pill: "N selected", Date, Priority, Move to, Delete, more.

## Board
Columns 260px wide with 34px gaps (dragging a gap changes one column, Display > Section width all of them), starting with "(No Section)". A card that would take in the dragged one has a 2px coral edge and a coral tint; its top and bottom quarter (16px at most) mean the gap. Heading, count, collapse or expand all subtasks, more. Cards #282828, radius 10, padding 12, 10px apart, same content as a row. A section dropped above or below another shares its column; each gets the height it needs, and the long ones scroll when there is not enough. "Add task" under each; "Add section" after the last.

## People
A person's card has a 26px circle with initials, its ring in the priority color, instead of the checkbox; below the name the faint line "Met Jun 29 · 6 months ago", then "Time to reach out" in the orange of tomorrow. The pill counts next steps and contacts, and folds both: next steps with their checkboxes, then contacts with 19px round type icons in the same column, joined by a line, notes cut after 3 lines. In the dialog: circle 36px, name, About; Next time; Timeline with 28px round type icons joined by a line. Right column begins with Last contact, Last met, Keep in touch. Fields people have no use for (date, deadline, alerts, reminder) show only when set.

## Calendar
Title, "December 2026" below, right side: previous, Today, next. The month grid fills the height with 4 to 6 weeks and scrolls without pages, this week at the top, Sunday first, day number at top right of each cell, today's number in a coral square, past days faint, every other month a shade lighter, a 2px line and "April 1" where a month begins. Pills 20px tall filled with the priority color darkened (p1 #7d3a37, p2 #7a4d12, p3 #23457d, p4 #333), checkbox, cut-off title, time, alert and repeat icons; deadline entries use a target icon. "N more" opens that day; tasks can be dragged out of it, and it hides meanwhile.
The week with a mouse: seven columns in one scrolling grid, 48px per hour, opened at 7 AM or the earliest task before. Stuck to its top are the days and, up to 40% of the height, what has no time. A task takes up half an hour; tasks too close share the width. A coral line shows the present time; while dragging, a blue bar shows the time of a drop. On touch screens the week is a list of days.

## Search
640px panel, 160px from the top: field with "Search or type a command", then Recently viewed, Navigation with shortcut hints, then results.

## Completed
Goal cards, then the activity card: 53 weeks of 11px squares 3px apart (14px on the phone, where it scrolls and opens at today), rows from the chosen first day of the week, five shades of green. Its heading is the year's total, or the day under the mouse or tapped. Then the history by day.

## Recently deleted
The rows of the history by day: ring, check, section or project icon; name with "5 subtasks" below; project, time and a Restore button.

## Phone (under 640px)
Sidebar becomes a drawer; bottom bar with Home, Inbox, Calendar, Browse; round Add button bottom right; dialogs become bottom sheets; touch targets at least 44px; swipe right completes, swipe left schedules.
