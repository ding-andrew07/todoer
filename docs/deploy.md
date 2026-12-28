# Putting Todoer on a server

This gives you your own Todoer at an address such as `https://todo.example.com`, for your phone and your Windows PC. No earlier experience is needed. Plan about an hour for the first time.

Not tried yet: these steps were written on a PC without Docker. The server, the app build and the restore command were run there without it; the files in `deploy/` themselves were not.

Commands marked **PC** go into PowerShell on Windows, those marked **server** into the window that is connected to the server. Replace `todo.example.com` with your own name and `203.0.113.10` with the number of your server.

## 1. What you need

**A server**: a small rented Linux computer (search for "VPS").
- System: Ubuntu 24.04 LTS.
- Memory: 1 GB. Todoer itself used 230 MB in a test with 10 000 tasks; the rest is for the system, Docker, and building the app.
- Disk: 10 GB. Nearly all of it is the system and Docker; 10 000 tasks took 12 MB, and up to 14 daily backups are kept.
- The smallest processor is enough.

**A name**: a domain you own, or a part of one, such as `todo.example.com`. Phones only allow installing the app and receiving alerts over HTTPS, and that needs a name.

**A key to log in to the server**. On the **PC**:

```powershell
ssh-keygen -t ed25519
Get-Content $HOME\.ssh\id_ed25519.pub
```

Press Enter for the file name and choose a passphrase. The second command prints one line. Paste it where the provider asks for an SSH key while you create the server. The file without `.pub` is secret and stays on your PC.

**Point the name at the server**: where you manage your domain, add a record of type `A`, name `todo`, value `203.0.113.10`. Do not add an `AAAA` record: with this setup all visitors over IPv6 would look like one to the protection against guessing. It can take up to an hour until this works:

```powershell
nslookup todo.example.com
```

must show the number of your server.

## 2. Prepare the server

**PC**: connect. Answer `yes` when asked whether you trust it the first time.

```powershell
ssh root@203.0.113.10
```

(Some providers use `ubuntu` instead of `root`. If so, skip the next block and use that name instead of `me` below.)

**Server**: make a user of your own, so that you do not work as `root`:

```bash
adduser me
usermod -aG sudo me
rsync --archive --chown=me:me ~/.ssh /home/me
```

**PC**: open a second PowerShell window and check that `ssh me@203.0.113.10` works. Continue there. Keep the first window open until the end of this chapter, as a way back.

**Server**: install updates and Docker, and have security updates installed automatically:

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y docker.io docker-compose-v2 docker-buildx unattended-upgrades ufw
sudo systemctl enable --now docker unattended-upgrades
```

Allow logging in only with your key, and not as `root`:

```bash
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' | sudo tee /etc/ssh/sshd_config.d/00-own.conf
sudo sshd -t && sudo systemctl restart ssh
```

Close everything except SSH and the web:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

With only 1 GB of memory, add 2 GB on disk as a reserve for building the app:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

**PC**: check in a new window that `ssh me@203.0.113.10` still works. Only then close the first one. If the provider has a firewall of its own, open ports 22, 80 and 443 there too.

## 3. Copy Todoer to the server

**PC**, in the Todoer folder. This packs only the code; your tasks, `.env` and other private files stay on the PC.

```powershell
tar -czf "$HOME\todoer.tgz" --exclude node_modules --exclude dist --exclude .env package.json package-lock.json tsconfig.json packages/core packages/app packages/server packages/desktop/package.json packages/importer/package.json deploy
scp "$HOME\todoer.tgz" me@203.0.113.10:
```

**Server**:

```bash
mkdir -p ~/todoer && tar -xzf ~/todoer.tgz -C ~/todoer
```

## 4. Settings and password

**Server**:

```bash
cd ~/todoer/deploy
cp .env.example .env
chmod 600 .env
openssl rand -hex 24
nano .env
```

`openssl` prints a password of 48 characters. Do not make one up yourself: this password is all that stands between the internet and your tasks. In `nano`, write your name after `TODOER_DOMAIN=` and the password after `TODOER_TOKEN=`, then save with Ctrl+O, Enter, and leave with Ctrl+X. Also store the password in your password manager; you need it once on every device.

## 5. Start

**Server**, in `~/todoer/deploy`:

```bash
sudo docker compose up -d --build
sudo docker compose ps
```

The first time takes a few minutes. Afterwards `todoer` should be `Up ... (healthy)` and `caddy` `Up`. Both start again by themselves after a crash or a restart of the server. Caddy fetches the certificate for HTTPS by itself and renews it.

Open `https://todo.example.com` and sign in with the password.

If something is wrong:

| What you see | What to do |
|---|---|
| Page does not open | `nslookup` must show your server; ports 80 and 443 must be open; then look at `sudo docker compose logs caddy` |
| Certificate warning | Wait two minutes. Then as above |
| `forbidden_host` | `TODOER_DOMAIN` is not exactly the name in the address bar. Correct `.env`, then `sudo docker compose up -d` |
| "Too many attempts" | Wait a minute |
| `todoer` keeps restarting | `sudo docker compose logs todoer` tells why |

## 6. Connect your devices

- **Android**: open the address in Chrome, sign in, then choose "Install app" in Chrome's menu. Turn on alerts in the settings of the installed app and send a test alert.
- **Windows**: in the settings of the Todoer app, enter the address and the password. Your present tasks are then copied to the server.

Signing out makes one browser forget its session. If a device is lost, change the password: write a new one into `.env`, run `sudo docker compose up -d`, and sign in again on the others. That ends every session at once, and stops the alerts to all devices, as these show the titles of your tasks. Then open Todoer on each phone you still have, sign in, and send a test alert from the settings: this also turns its alerts on again.

What was already on the lost device stays there, so also lock or erase it with "Find My Device".

## 7. Update

**PC**: pack and copy as in chapter 3. **Server**:

```bash
rm -rf ~/todoer/packages
tar -xzf ~/todoer.tgz -C ~/todoer
cd ~/todoer/deploy
sudo docker compose build --pull
sudo docker compose pull caddy
sudo docker compose up -d
sudo docker image prune -f
```

`.env` and your tasks are not touched. Do this about once a month even without a new version of Todoer (then only the lines from `cd` on): it brings security updates of Node and Caddy, which the automatic updates of the server do not cover. Now and then also run `sudo apt update && sudo apt upgrade -y && sudo reboot`.

## 8. Backups

The server writes one backup a day and keeps the newest 14. They are on the same server, so copy them somewhere else from time to time, for example once a week.

**Server**:

```bash
cd ~/todoer/deploy
sudo rm -rf backups-copy
sudo docker compose cp todoer:/data/backups ./backups-copy
sudo chown -R "$USER" backups-copy
```

**PC**:

```powershell
scp -r me@203.0.113.10:todoer/deploy/backups-copy "$HOME\Documents\todoer-backups"
```

The files contain all your tasks and are not encrypted. Every device also has a full copy and sends it to the server when the server has lost something.

## 9. Restore

Use this when the database is lost or damaged. It is not an undo: your devices notice that the server went back and send it everything it lacks, including later edits and deletions.

**Server**, in `~/todoer/deploy`: stop, list the backups, put one back, start.

```bash
sudo docker compose stop todoer
sudo docker compose run --rm todoer node packages/server/src/restore.ts
sudo docker compose run --rm todoer node packages/server/src/restore.ts todoer-2026-12-25.sqlite
sudo docker compose up -d
```

The database from before is kept as `todoer-before-restore-...sqlite` among the backups. Always use this command instead of copying the file yourself: it checks the backup, and gives the database a new id by which the devices notice.

On a new server, follow chapters 1 to 5, copy a backup from the PC into `~/todoer/deploy/backups-copy`, and restore from there:

```bash
sudo docker compose stop todoer
sudo docker compose run --rm -v "$PWD/backups-copy:/from:ro" todoer node packages/server/src/restore.ts /from/todoer-2026-12-25.sqlite
sudo docker compose up -d
```

The keys for alerts are not part of the backups. On a new server, open Todoer on each phone and check with a test alert; turn alerts off and on again if none arrives.

## 10. Keeping it safe

What this setup already does: only Caddy can be reached from outside; Todoer runs without special rights and can write only to its data folder; ten wrong passwords a minute from one address are the limit; tasks and passwords are not written to logs. The titles of tasks in alerts are encrypted for the receiving device, so Google, which passes them on, cannot read them. But the phone may show them on its lock screen; Android's settings for notifications can hide them there.

What is up to you:
- Never share `.env` or the password, and never put them into a chat, an email or a code repository.
- Protect the accounts at the server provider and at the domain provider with two-factor sign-in. Whoever controls those controls the server.
- Install updates (chapter 7).
- Do not add `ports:` to `todoer` in `docker-compose.yml`. It would go around Caddy, HTTPS and the limit on guessing, and Docker opens such ports even when `ufw` forbids them.
- Do not put another proxy or a CDN in front. The limit on guessing trusts exactly one proxy, which is Caddy.
- `sudo docker compose down` is harmless. `sudo docker compose down -v` deletes all tasks and backups on the server.
