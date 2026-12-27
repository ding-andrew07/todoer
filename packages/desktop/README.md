# packages/desktop

The Windows app: a window on a local server, a tray icon, alerts, the Markdown folder, and a link to a remote server.

```
npm run desktop -w packages/desktop        # build and start
npm run dev -w packages/desktop            # with its own copy of the tasks; changes to the screens show at once
npm run desktop:build -w packages/desktop  # release/Todoer/Todoer.exe, runs without Node; copy the whole folder
npm run desktop:install -w packages/desktop # the same, installed in %LOCALAPPDATA%\Programs\Todoer; quit the app first
npm run desktop:installer -w packages/desktop # release/installer/Todoer-Setup-x.y.z.exe, for other people
npx vitest run packages/desktop            # logic
npm run e2e -w packages/desktop            # starts the real app with temporary data
```

Data is in `%APPDATA%\Todoer`: `todoer.sqlite` with `backups/`, `desktop.json` (token, port, window, folder), `alerts.json` (what was shown), `remote.json` (how far syncing with the remote server has come), `markdown/` (sync state and old versions per folder). `TODOER_DB` picks another database file, `--user-data-dir=...` another data folder.

`tests/chain.e2e.ts` runs the app together with a server as in the cloud and Chrome as a phone.

| File | What |
|---|---|
| `src/main.ts` | window, tray, dialogs, start and quit |
| `src/security.ts` | keeps windows on the local server, sends links to the browser, adds the token |
| `src/preload.ts`, `desktop-api.ts` | `window.todoerDesktop`, used by the settings page |
| `src/remote.ts` | keeps the local server and a remote one the same; without Electron |
| `src/remote-http.ts`, `secret.ts`, `inbox.ts` | talking to the remote server, keeping its password, one Inbox out of two |
| `src/alerts.ts` | which alerts to show; without Electron |
| `src/markdown-folder.ts` | the folder as a sync client; without Electron |
| `src/rebase.ts` | what a file is compared with after only part of its edits could be applied |

Import from Todoist (needs `TODOIST_API_KEY` in `.env`; quit the app first): `node packages/importer/src/cli.ts load "%APPDATA%\Todoer\todoer.sqlite"`. It can be repeated: changes made in Todoer are kept.

Rules worth knowing:

- Closing the window leaves the app in the tray. Quit from the tray menu or with Ctrl+Q.
- The server keeps one port, because the page's own storage belongs to its address. If that port is taken, another is used for that run.
- Alerts "before" a task without a time count back from 9:00 of its day. An alert that was already past when it was set is not shown.
- Remote server: Settings, Server. `remote.json` holds two cursors, how far local changes have gone out and remote ones have come in. All steps can be repeated, so losing that file only means comparing everything once. When either database id changes, or a cursor goes backwards, both start again from 0.
- A value one side refuses is split off, kept in `remote.json` and offered again at the next start; one with a clock that is ahead is offered again every minute. Everything else goes on.
- The password is encrypted for this Windows user together with its address. A changed address in `desktop.json` therefore asks for the password again. Redirects are never followed.
- "Start with Windows" (Settings, General) is kept by Windows, not by us. It starts the app with `--hidden`, in the tray.
- The start menu entry is added by the built app on its first start, as Windows needs it for notifications.
