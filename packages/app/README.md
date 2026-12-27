# packages/app

The React client. It holds all data in memory, stores it in IndexedDB, and syncs in the background, so every screen reads and writes locally and works offline.

## Running

```
npm run dev -w packages/app        # Vite on 127.0.0.1:5173, /api goes to TODOER_API (default http://127.0.0.1:4500)
npm run build -w packages/app      # to packages/app/dist, which packages/server serves
npx tsc -p packages/app/tsconfig.json --noEmit
npx vitest run packages/app        # logic, in test/*.test.ts
npx playwright test foundation     # screens, in tests/e2e/*.e2e.ts
```

With sample data (kept in memory, nothing is written):

```
node packages/app/tests/e2e/demo.ts 4510
TODOER_API=http://127.0.0.1:4510 PORT=5180 npm run dev -w packages/app
```

Give every dev server its own `PORT`.

## Folders and owners

| Path | What | Owner |
|---|---|---|
| `src/data` | client store, IndexedDB, sync, clock, device settings | foundation |
| `src/ui` | tokens, shared pieces; import from `src/ui/index.ts` | foundation |
| `src/shell` | sidebar, `Screen` frame, router, shortcuts, dialog host, `act` | foundation |
| `src/tasks` | `TaskList`, `TaskDialog`, task menu, selection toolbar | tasks agent |
| `src/quickadd` | `QuickAdd` (dialog and inline), `DatePicker` | quick add agent |
| `src/screens/Home`, `Upcoming` | | screens agent |
| `src/screens/Project`, `Board`, `ProjectEditor` | | projects agent |
| `src/pwa` | service worker, updates, alerts of this device | |
| `src/screens/Search`, `Settings`, `Completed` | | search and settings agent |

Files marked PLACEHOLDER are simple working versions to replace. **Their exported props are fixed**, because other screens already use them.

## Data

Import from `src/data/index.ts`.

- `useAppState()`: core's `State`. Unchanged collections keep their identity.
- `useSelect((state, now) => ..., deps)`: derived data, recomputed when data, minute or deps change. For core selectors: `useSelect(homeView)`.
- `useNow()` updates every minute and at midnight, `useToday()` only at midnight. In event handlers use `readNow()`.
- `newId()`: ids for new items. Pass `id` in the command when you need to refer to the item afterwards.
- `client.getState()` in event handlers.
- `src/data/settings.ts`: `useSettings()`, `updateSettings({...})`, `noteRecent()`. For this device only, not synced. `weekStart` (0, 1 or 6) is the first weekday chosen in Settings; week grids should follow it.

**Changing data:** `act(command, message?)` from `src/shell/actions.ts`. One call is one undo step, so wrap several commands in `{ type: 'batch', commands }`. With a message it shows a toast with Undo. It returns the step, or null when nothing changed. `toggleTask(task)` is the checkbox.

How it stays correct:

- An edit goes to the outbox in a transaction of its own, then into the stored entities. Loading applies both, so a window closed right after an edit loses nothing.
- Stored entities are merged per field inside a transaction. Tabs can write in any order; they tell each other through a `BroadcastChannel`. Each tab has its own clock suffix.
- A server reply (patches, cursor, sent entries leaving the outbox) is stored in one transaction. Web Locks let one tab sync at a time and one hold the event stream; without them only requests are duplicated.
- The first request after (re)connecting only asks. If the server's cursor is lower than ours, or its database id (`db`) is another one, it lost data or a backup was put back, and everything is sent again.
- A change the server refuses stays in the outbox and in `status.rejected`. It is told about in a toast, in the sync notice and in a dialog (`shell/refused.tsx`) until a newer value replaces the refused one; whatever else was in its patch is then sent after all. `data/limits.ts` holds the server's limits, so fields stop before that happens.
- `Client.signOut()` ends the session and empties the device, but only when the server answers. `shell/sign-out.ts` asks first and tells the other tabs.
- A new device asks the server first and only then creates the Inbox: id `inbox`, lowest possible clock, so it never overrides an existing one. If an import brings another Inbox, the default is removed and core shows its tasks in the imported one.

## Shell

- `<Screen title breadcrumb actions wide heading>` frames every screen and sets the window title.
- `router.ts`: `navigate({ name: 'project', id })`, `openTask(id, idsOfTheList)`, `useLocation()`, `{...linkTo(route)}` for the props of an `<a>`, `taskLink(id)` for Copy link. A task opens as a dialog above the current screen and closes back to it.
- `dialogs.ts`: `openQuickAdd`, `openDatePicker(anchor, props)`, `openSearch`, `openProjectEditor`, `openSettings`, `openShortcuts`, `confirm({...}): Promise<boolean>`, `confirmDelete(what, name)`, and `openCustom((close) => <Dialog onClose={close} .../>)` for anything only one screen needs. Named dialogs are registered in `OpenDialog` and `DialogHost.tsx`.
- `project-tree.ts`: `projectRows(state)` gives the projects in order with depth, also for pickers. `projectMenu(project)` gives the menu entries.

**Shortcuts.** All keys are in `shortcut-catalog.ts`. Give one a meaning with `useShortcut('task.complete', handler)`. It is ignored while typing in a field, and works only in the topmost layer: a page shortcut is off while a dialog is open, and one used inside a dialog works there. Return `false` when it does not apply right now. `keysFor('task.complete')` is the text for tooltips and menus. Handle keys inside your own widget with `onKeyDown` and `preventDefault()`; a prevented key reaches neither shortcuts nor Escape handling.

**Back button.** On touch screens every layer that takes the focus, and the selection, put one extra entry in the history (`ui/back.ts`), so going back closes the top one first. A dialog with an address of its own gets `hasAddress`. Change the history only through `router.ts`, or inside `withoutGuard`.

## Installed web app

`src/pwa`, only on https or localhost, and neither on the dev server nor in the desktop app.

- `service-worker.ts` is built to `/sw.js` by `scripts/service-worker-plugin.ts` at the end of every build, with the list of files and a version made from their content. Each version has a cache that is filled completely or not at all, and a page gets all files from one of them. `/api` never goes through it.
- `updates.ts`: a new version waits until the app is hidden, or untouched for 30 seconds, with no dialog, text, selection, drag or toast. Then it takes over and the page reloads.
- `alerts.ts` turns alerts on for this device (Settings, Alerts) and subscribes again at every start. `push-message.ts` says what is shown for a message; a click opens the task in the window that is open, or else in a new one.
- The icons in `public/` are drawn by `node packages/app/scripts/icons.ts`.

To try it: build, start `packages/server` on a port and data folder of its own, and open it on `localhost`.

## Tasks

- `TaskList` draws rows or, with `look: 'cards'`, board cards. It brings hover actions, the menu, selection with its toolbar, inline editors, shortcuts, swipes and dragging along. Several lists on one screen act as one for the keyboard and the selection.
- For tasks drawn elsewhere: `openTaskMenu(event, task)` in `onContextMenu`, and the functions of `task-actions.ts` (`toggleComplete`, `moveToDay`, `setDue`, `moveTasksTo`, ...). They take a list of tasks and make one undo step with a toast.
- An element with `data-project-drop={projectId}` takes tasks dragged from a list; while one is over it, it also has `data-task-over`.
- The shortcuts act on the selection, or else on the task under the mouse or focus (`lists.ts`).

## Shared pieces

- `Menu`: usually `openMenu({ anchor, items, label })`, or `openContextMenu(event, label, items)` in `onContextMenu`. Entries: items, `submenu`, `row` (icon buttons), `divider`, `heading`. `accessKey: '1'` picks an entry directly.
- `Popover`: attached panel. `modal={false}` for suggestions under a field: focus stays in the field.
- Phones: a target is at least 44 px (`tests/e2e/touch-size.ts` measures it), and holding a task without moving opens its menu. `ui/keyboard.ts` sets `--keyboard` to what the keyboard covers; anything fixed to the bottom must leave it free.
- `Dialog`: `onClose` is a request; ask first when text would be lost. Mark the first field `data-autofocus`, not `autoFocus`.
- `showToast`, `Checkbox`, `Button`, `IconButton`, `tip(label, keys)` for tooltips on any element, `InlineMarkdown`, `plainText`, `ProjectIcon`, `projectColor`, `PROJECT_COLORS`, `PROJECT_ICONS`, `useIsPhone`.
- Clicks and keys inside layers do not bubble to the React parents that rendered them.

Styles: one `Name.module.css` next to each component, colors only from `src/ui/tokens.css`. Phone rules go in `@media (max-width: 639px)`. The server's content security policy forbids inline `<style>` and scripts, and anything from other sites; React's `style` prop is fine.

## Screen tests

```ts
import { expect, test } from './helpers.ts';

test('...', async ({ page, open, server }) => {
  await open('#/project/work');
  // act on the page, then check what was synced
  await expect.poll(() => server.state().tasks.get('dentist')?.priority).toBe(1);
});
```

Each test gets the real server with its data in memory on a free port, and the sample data from `tests/e2e/seed.ts` (`test.use({ seed: emptySeed() })` for none, `null` for a brand new server, or build your own with `SeedBuilder`). The date is always Wednesday 2026-03-11, 10:00 in New York. `server.run(command)` makes a change as another device. A test fails on console errors and on any request to another site. Name files `*.e2e.ts`. The service worker is off except in `pwa.e2e.ts`; push messages come from a small fake service there, never from a real one.
