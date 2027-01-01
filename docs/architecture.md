# Architecture

- `packages/core`: pure logic. Every change is a `Command` run by `execute`, which yields `Patch[]`. Copies converge by merging patches per field, highest clock wins.
- `packages/server`: Node HTTP server with SQLite (`node:sqlite`). Stores and merges patches, serves the built app. Knows nothing about to-do rules, except that it sends alerts to phones by core's `openAlerts`. The same server runs inside the desktop app on 127.0.0.1 and, later, in the cloud.
- `packages/app`: React client for desktop and phone. Keeps a full copy and an outbox in IndexedDB, so it works offline.
- `packages/desktop`: Electron window, local server, the Markdown folder, which is one more sync client, and the link to a remote server.
- `packages/importer`: one-time Todoist import.

## Sync protocol
`POST /api/sync`, JSON `{ deviceId: string, cursor: number, patches: Patch[] }` -> `{ db: string, cursor: number, patches: Patch[], more: boolean }`.
- The server merges incoming patches, giving every field that changed a new sequence number, then returns all fields whose sequence is above `cursor` (grouped into patches with their clocks), at most 2000 per response; `more` means call again.
- Safe to repeat: patches are idempotent, so a client resends its outbox until it gets a reply. Clients drop outbox entries only after a successful reply.
- Clients call `clock.observe` on every clock received. Clocks more than 5 minutes ahead of the server are rejected with 400 `clock_skew`.
- `db` is a random id made with the database. `packages/server/src/restore.ts` puts back a backup and gives it a new one. A client that sees another id than before sets its cursor to 0 and sends its full copy again. A client that has no id yet, as after an update, only remembers it.
- A client also starts over when the reply's cursor is lower than its own. Sequence numbers start above the time the database was opened, so numbers handed out before a restore are not used again.
- Deleting a project or section gives everything it deletes the same clock. A client that has received everything and finds something with that clock whose place is elsewhere by now brings it back (`movedAway` in core): another device had moved it out.
- `GET /api/events` is a server-sent-events stream that emits `{cursor}` after each merge, so other clients sync at once.
- `GET /api/health` -> `{ ok: true }`. Errors are `{ error: code, message, index? }` with a 4xx or 5xx status.
- `POST /api/login { token }` sets the cookie, `POST /api/logout` clears it. The session itself ends only when the token is changed, which also removes all subscriptions to alerts. Wrong tokens are limited to 10 a minute per address (IPv6: per /64).
- Auth: `Authorization: Bearer <token>` or the `todoer_session` cookie. With no token configured the server refuses to listen on anything but 127.0.0.1. Requests with an unexpected Host or Origin are refused, also locally, so web pages in a browser cannot reach it.
- Text answers from 1 KB are sent as brotli or gzip. Files outside `assets/` are `no-cache` with an ETag.

## Times
- Stored and synced as moments in UTC, `2027-01-05T13:00Z`: `due.date`, `deadline`, `at` of a fixed alert and `dueDate` of a completion. Whole days, `2027-01-05`, have no zone and stay that day everywhere. A repeating `due` with a time also has `zone`, the IANA name its rule goes by.
- Core's rules, the app and the Markdown files work with the device's wall clock. Each client converts at its edge: `localizer` for what it reads, `pinPatches` for what it writes. In local data `due.zone` is there only when it is another zone.
- Times without a zone, from older versions and the import, count as local until the app turns them into moments after a sync (`pinOldTimes`), with a clock just above the old one so that later edits still win.
- A task has one date: `due`, or `deadline` when its toggle is on. Where both are on the same day, from older versions, an import or Markdown, the app keeps only the deadline after a sync (`mergeDeadlines`), in the same way. With two different days both stay, and the task goes by its `due`.

## Alerts to phones
Only with the server option `push: true` (`main.ts` sets it, the desktop app does not); otherwise `/api/push/*` is 404. All need the same sign-in as `/api/sync`.
- `GET /api/push/key` -> `{ publicKey }`. `POST /api/push/subscribe { subscription, timeZone, name }`, repeated to update. `POST /api/push/unsubscribe { endpoint }`. `POST /api/push/test { endpoint }`.
- Error codes: `unknown_push_service` (400), `unknown_device` (404), `too_many_devices` (409, limit 20), `push_failed` (502).
- Payload: `{ type: 'alert', taskId, title, body, at }` with `at` in ms since 1970, `title` cut to 300 characters and `body` the due date as text, "Deadline: ..." when the alert counts from it, or `''`; or `{ type: 'test', title, body }`.
- An alert is noted as sent, per device, task and moment, once the push service has answered. A crash between the two sends it again, and the tag `taskId@at` then replaces the first one. Alerts are sent up to 30 minutes late, which also ends retries. Alerts from before the device subscribed are not sent.
- The push service keeps a message 12 hours for a phone that is offline. Completing the task in that time no longer stops it.
- Keys and subscriptions are in `<name>-push-keys.json` and `<name>-push.sqlite` beside the database, not in its backups.

## Desktop and remote server
The desktop app's window only talks to the local server. `packages/desktop/src/remote.ts` copies patches between that server and a remote one, clocks unchanged, with one cursor for each side's database.
- A cursor moves only after the other side has confirmed; what was just stored here is recognized by field, clock and value and not sent back.
- Joining two sides that both have data merges them. If that leaves several Inboxes, the one with the smallest id other than `inbox` stays; live sections of the others move there and the others are deleted. Tasks are not rewritten, because core shows tasks of a deleted project in the Inbox.

## Markdown folder
Format: `docs/markdown-format.md`. Front matter also carries `rev`, a short hash of the rendered text. The last 50 rendered versions of each file are kept by rev, outside the folder; an edited file is compared with the version whose rev it carries, so writing back an old copy cannot undo newer changes. A missing or unknown rev never deletes anything. When some lines of a file have errors, the others are applied and the file keeps its text; its base is then replaced by one that has the applied changes, because planning again from the old base would repeat them (`planFolder` names such files in `rebaseFiles`).
