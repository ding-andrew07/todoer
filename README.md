<img src="packages/app/public/icon.svg" width="72" alt="">

# Todoer

A personal to-do app for Windows, and for Android through a server of your own. It works offline, keeps your tasks on your own devices, and can keep them as Markdown files too.

Projects with lists and boards, a calendar with a week by the hour, subtasks, repeating tasks, alerts, quick add in plain words ("pay rent every 1st p1 #Home"), and people to keep in touch with. Deleted things can be brought back.

## Install on Windows

1. Download **Todoer-Setup-x.y.z.exe** from the [latest release](https://github.com/ding-andrew07/todoer/releases/latest).
2. Open it. The installer is not signed, so Windows may say "Windows protected your PC". If you trust this project, choose **More info**, then **Run anyway**.
3. Todoer installs for your Windows user, without administrator rights, and can then be found in the Start menu.

For 64-bit Windows 10 and 11. No account is needed. To update, quit Todoer from its tray icon and run the newer installer; your tasks stay.

- **Your tasks** are in `%APPDATA%\Todoer`, with a backup for each day in `backups`. Nothing is sent anywhere unless you connect a server.
- **Start with Windows**: in Todoer under Settings, General.
- **Uninstall**: Windows Settings, Apps, Installed apps. Your tasks are kept; delete `%APPDATA%\Todoer` to remove them as well.

## Use it on Android, and sync

There is no shared server. To sync, you run your own small one, and install the app on the phone from its address: see [docs/deploy.md](docs/deploy.md). It is in daily use this way.

## Build it yourself

Needs [Node.js](https://nodejs.org) 24.24 or newer. Older versions of Node 24 can crash on Windows.

```
git clone https://github.com/ding-andrew07/todoer.git
cd todoer
npm ci
npm run desktop -w packages/desktop            # build and start
npm run desktop:installer -w packages/desktop  # make the Windows installer
npm test
```

## Import from Todoist

A one-way copy. You need the source code (above) and Todoer started once and then quit from its tray icon. Put your Todoist API token into a file named `.env` in the main folder, as `TODOIST_API_KEY=...`, then in PowerShell:

```powershell
node packages/importer/src/cli.ts load "$env:APPDATA\Todoer\todoer.sqlite"
```

## More

- [How it is built](docs/architecture.md), [the Markdown format](docs/markdown-format.md), [what it can do](docs/spec.md)
- The desktop app: [packages/desktop](packages/desktop/README.md); the screens: [packages/app](packages/app/README.md)

Todoer is not connected with Todoist or Doist.

## License

[MIT](LICENSE)
