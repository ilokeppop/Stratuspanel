# Stratus Panel

A lightweight game server control panel in the spirit of Pterodactyl: a web **panel** plus **Wings**, a daemon that runs the servers on each machine.

Both parts are plain Node.js with **no packages to install**: no PHP, MySQL, Redis, Composer or build step. The panel is one process with a built-in SQLite database.

```
 Browser ──HTTPS──> Caddy (optional) ──> Panel ──HTTP + token──> Wings (node 1)
                                           │  │                └─> Wings (node 2) ...
                                       SQLite  └─ mysql client ─> MariaDB/MySQL (per-server databases)
```

## Features

**Servers**
- Start, stop, restart, kill; live console (streamed, not polled); command box; memory and CPU graphs
- **Eggs and nests:** reusable server templates (start command, Docker image, variables, optional file downloads); import and export as JSON
- **Port allocations:** per-node pools of IP:port, automatic assignment, extra ports per server, `{{PORT}}` in commands, ports published in Docker mode, "port already in use" check
- **Startup variables:** users can edit the variables an egg marks as editable
- **Files:** browse, edit, upload, download, rename, delete; jailed to the server's folder
- **Backups:** create, download, restore, delete
- **Crash recovery:** optional auto-restart when a server crashes (gives up after 5 restarts in an hour), with an email to the owner. Stopping a server yourself never counts as a crash
- **Resource history:** CPU and memory graphs for 1 hour to 7 days, sampled every minute while a server runs
- **Cloning:** copy a stopped server's files and settings into a new server (admins)
- **Per-server limits:** CPU (percent of one core), disk (MB of files) and process count, set when creating a server or in its Settings tab. See *Per-server limits* below
- **Moving between nodes:** copy a stopped server's files to another node and remove them from the old one (admins). Extra port allocations are released; the primary port is reassigned
- **Scheduled actions:** every N minutes run a power action, a console command, or a backup
- **Databases:** each server can create MySQL/MariaDB databases (generated credentials, password rotation, per-server limit)

**People and access**
- Admin and user roles; admins create servers, nodes, eggs, users
- **Fine-grained sharing:** give another user exactly the permissions you choose (19 of them: console, each power action, files read/write/delete, backups, startup, network, schedules, databases, sharing)
- **API keys:** automate the panel with `Authorization: Bearer stk_...` (full or read-only, optional IP allow-list)
- **Email (SMTP):** password-reset links, user invitations, sharing notices
- Scrypt password hashing, optional TOTP 2FA with **8 one-time recovery codes**, a **sign-in activity log** per user (IP, browser, success or failure), CSRF protection, login rate limiting, strict CSP
- **Notifications:** an in-panel Alerts page with an unread badge, plus optional **Discord and Slack webhooks** that receive the same messages. Crashes, finished moves and clones, failed schedules and recovery-code use all notify the right person
- **Permission groups:** admins create groups with panel-wide permissions (create servers, manage nodes, manage eggs, manage users, change settings, see all activity, full control of every server) and add members. Groups work alongside per-server sharing
- **Themes and language:** system, dark or light theme, four accent colours, and English, Spanish or German for the navigation and main headings
- Node tokens, database passwords and the SMTP password are **encrypted at rest**

## Requirements

- Linux with **systemd** (Debian/Ubuntu, Fedora/RHEL, or Arch for the installer)
- Root access for installation
- Node.js **22.5+** for the panel (the installer sets this up); Wings needs Node 18+
- `tar` on every node (used for backups)
- **Docker** is installed for you whenever Wings is installed (the installer enables it at boot and checks it answers). It is required for Wings' isolation and for the CPU, memory and process limits
- A `mysql` or `mariadb` command-line client on the panel machine, only if you want per-server databases (the installer can set this up)

## Install

Keep `install.sh`, `uninstall.sh`, `panel/` and `wings/` together in one folder, then:

```bash
sudo bash install.sh
```

The installer asks what to install (panel, Wings, or both), directories and ports, the admin login, optional HTTPS and optional databases. Installing Wings always installs and enables Docker. When it finishes it prints the panel URL.

| What | Where |
|---|---|
| Panel code | `/opt/stratus/panel` |
| Panel database + encryption key | `/var/lib/stratus/` (`stratus.db`, `secret.key`) |
| Panel config | `/etc/stratus/config.json` |
| Wings code | `/opt/wings` |
| Server files / backups | `/var/lib/wings/servers/<id>/data`, `/var/lib/wings/backups/<id>` |
| Wings config | `/etc/wings/config.json` |
| Services | `stratus-panel`, `wings` (systemd) |

**Upgrading from an earlier Stratus version:** run `sudo bash install.sh --update`. The database upgrades itself on first start: your users, servers and nodes are kept, node tokens get encrypted, users who were shared a server keep their previous access, and the starter eggs are added.

### HTTPS with Let's Encrypt

Answer **y** to the HTTPS question and give a domain name. The installer sets up [Caddy](https://caddyserver.com), which gets a certificate from Let's Encrypt and renews it automatically. It asks for a domain, an optional email for expiry notices, and whether to use Let's Encrypt **staging** (test certificates with no rate limits; browsers will warn) for a dry run.

**DNS check:** before installing anything, the installer compares your domain's DNS with this server's public IP and warns you:

| Warning | What it means |
|---|---|
| No DNS records | Create an `A` record pointing to this server |
| `A` record points elsewhere | Let's Encrypt would validate the wrong machine |
| `AAAA` (IPv6) record doesn't match | The most common cause of failures: Let's Encrypt prefers IPv6. Fix or delete the `AAAA` record |
| Could not detect this server's IP | The record can't be verified automatically |

After a warning you can fix DNS and press **r** to re-check, **c** to continue anyway, or **a** to abort. With Cloudflare, use *DNS only* (grey cloud) until the certificate is issued. The installer also warns if something else is on port 80/443, offers to open them in `ufw`/`firewalld`, and at the end checks that the certificate was really issued. If it wasn't, Caddy keeps retrying; see `journalctl -u caddy -n 40`.

### Adding more nodes

On the extra machine run the installer and choose **Wings only**. It prints a URL and a token. In the panel, open **Nodes → Add node** and enter them. Open Wings' port (9090 by default) **only to the panel's IP address**.

## First steps

1. Log in with the admin account you created.
2. **Nodes:** check your node is *online*, then click **Ports** and add some allocations, for example `25565-25575`.
3. **Users:** create accounts (or invite people by email once email is set up).
4. **Servers → New server:** pick an **egg** (for example *Minecraft / Java Edition*), the owner and node. The first free port is assigned automatically.
5. Open the server → **Files** → upload your server jar → **Console** → **Start**.

## Eggs and nests

An egg describes a kind of server. Under **Eggs** you can edit the built-in ones (Minecraft Java, Node.js, Python), create your own, and import/export them as JSON to share.

An egg has:
- a **start command**, which may contain placeholders: `{{PORT}}`, `{{SERVER_IP}}`, `{{MEMORY}}`, `{{SERVER_ID}}` and your own variables such as `{{JARFILE}}`
- an optional **Docker image** and **stop command**
- **variables**: a `KEY`, label, default value and whether users may edit it. Every variable is also passed to the process as an environment variable
- optional **downloads**: `https://` URLs fetched once when a server is created, for example the server jar. URLs and paths may use variables, e.g. `https://example.com/{{VERSION}}/server.jar`

A server gets its **own copy** of the egg's settings when created, so editing an egg later never changes existing servers.

Rules to know:
- Values used **inside the start command** may only contain letters, digits and `_ . : / @ = , + -` (so a value can never inject extra arguments). Anything else is still available as an environment variable.
- Start commands are **not run through a shell**; quotes work, pipes and `&&` do not. Wrap with `sh -c '...'` if you need them (`$VARIABLES` then work inside the quotes).
- Downloads only accept `https://`, follow at most 5 redirects, are size-limited (1 GB by default), and **refuse private, loopback and link-local addresses** so an egg cannot be used to probe your internal network. (`allow_private_downloads` in Wings' config turns that off for testing.)

## Port allocations

Under **Nodes → Ports**, add ports to a node, optionally bound to one IP (default: all addresses). Servers use one **primary** allocation, available as `{{PORT}}` / `{{SERVER_PORT}}`, and can have extra ones (users with the *Manage allocations* permission can add, remove and switch). An allocation belongs to one server at a time.

- Without Docker, Wings **refuses to start** a server whose port is already in use on the machine.
- With Docker, each allocation is published for TCP and UDP.
- Nodes without any allocations still work; servers just get no port.

## Databases

1. Install MariaDB/MySQL somewhere (the installer can do it on the panel machine) and make an account for the panel with `CREATE USER` and `GRANT OPTION` rights.
2. **Settings → Database hosts → Test and add.** The panel checks the credentials before saving.
3. Users with the right permission open a server's **Databases** tab and create databases. Names and passwords are generated (`s<serverid>_xxxx`), the password is shown with copy/rotate buttons, and each server has a limit (admins can change it in the server's Settings).

The panel talks to the database through the `mysql`/`mariadb` command-line client, with the admin password given in a temporary file that only the panel can read and that is deleted right after.

## Sharing and permissions

On a server's **Sharing** tab, add a username and tick what they may do, or use a preset (*Everything*, *Console + power*, *Read-only*, *Nothing*). Permissions can be changed later. The tabs and buttons a user sees follow their permissions, and the server enforces them too. Owners and admins can always do everything.

## API keys

**Account → API keys → Create key.** The key is shown once.

```bash
curl -H "Authorization: Bearer stk_..." https://panel.example.com/api/servers
curl -X POST -H "Authorization: Bearer stk_..." -H "Content-Type: application/json" \
     -d '{"action":"restart"}' https://panel.example.com/api/servers/SERVER_ID/power
```

A key acts as its owner: a normal user's key sees their servers, an admin's key can use the admin endpoints. **Read-only** keys can only use `GET`. Keys can be limited to specific IP addresses, cannot change passwords, 2FA or other keys, and are stored only as hashes. Keys are limited to 600 requests per minute per IP.

## Email

**Settings → Email:** set the **panel URL** (used inside emailed links, so it must be the address people really use), your SMTP server, and press *Send test*. SSL/TLS, STARTTLS and plain are supported; the panel refuses to send a password over an unencrypted connection to a remote server.

Then you get:
- **Forgot password** on the login page (a one-hour, single-use link; works with the user's username or email)
- **Invitations:** when creating a user, tick *Email an invitation link*; they choose their own password
- A notice when someone is given access to a server

Reset links put the token in the `#fragment` so it never reaches server logs or `Referer` headers.

## Per-server limits

| Limit | Setting | What it does | Enforced by |
|---|---|---|---|
| Memory | `memory` (MB) | Caps the server's memory | Docker mode only (`-m`). Otherwise shown, not enforced |
| CPU | `cpu_limit` (100 = one core, 0 = none) | Caps CPU time | Docker mode only (`--cpus`). Without Docker it is **not enforced** |
| Disk | `disk_limit` (MB, 0 = none) | Caps the files in the server folder | Panel writes, uploads and imports are refused when they would go over. A watchdog in Wings checks every 30 seconds and **stops** a running server that goes over, so programs that write files are covered too |
| Processes | `pids_limit` (0 = none) | Caps the number of processes the server starts | Docker mode (`--pids-limit`). Without Docker, the Wings watchdog stops the server when it goes over |

Notes:
- Disk usage counts the server folder only. Backups are stored separately and are not counted.
- A disk check can see a file become too large only at the moment it is written. The watchdog catches the rest within about 30 seconds.
- Limits apply on the next start. Disk limits apply immediately to panel writes.
- The Stats tab shows current disk use against the limit.
- Wings' watchdog interval is `watch_interval_ms` in `/etc/wings/config.json` (default 30000).
- To enforce CPU and process limits on a server without Docker, you need cgroups, which Stratus does not manage yet.

## Configuration

**Panel** (`/etc/stratus/config.json`): `{ "host": "127.0.0.1", "port": 8080, "data_dir": "/var/lib/stratus", "trust_proxy": true }`

Set `trust_proxy` to `true` only behind a reverse proxy (the installer does this for the Caddy setup).

**Wings** (`/etc/wings/config.json`):

```json
{ "token": "long-random-token", "host": "0.0.0.0", "port": 9090, "data_dir": "/var/lib/wings", "docker": true,
  "max_upload_mb": 512, "max_download_mb": 1024, "max_backups": 10,
  "tls": { "cert": "/path/fullchain.pem", "key": "/path/privkey.pem" } }
```

`tls` is optional (use a certificate the panel trusts). Restart after editing: `sudo systemctl restart stratus-panel` / `wings`.

## Command-line tools

```bash
P="sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings /opt/stratus/panel/server.js"

echo 'NEWPASSWORD' | $P --reset-password USERNAME        # reset a password
echo 'PASSWORD'    | $P --create-admin NEWADMIN           # create an admin
$P --add-node "Name" http://10.0.0.5:9090 TOKEN           # register a node
$P --set-app-url https://panel.example.com                # URL used in emails
echo 'DBPASS' | $P --add-dbhost "Name" 127.0.0.1 3306 ADMIN_USER
```

Passwords are read from standard input so they never appear in the process list.

## Operations

```bash
journalctl -u stratus-panel -f      # panel logs
journalctl -u wings -f              # Wings logs
sudo bash install.sh --update       # install new code from this folder, keep all data
sudo bash uninstall.sh              # remove (asks before deleting data)
```

**Back up the panel:** stop it (`systemctl stop stratus-panel`) and copy `/var/lib/stratus/`. **Keep `secret.key` with the database**: without it the encrypted values (node tokens, database and SMTP passwords) cannot be read. Game server files and backups live on each node under Wings' data directory.

## Accounts, notifications and groups

**Recovery codes.** Turning on 2FA shows eight codes once. Each code signs you in one time if you lose your authenticator. Generate new ones on the Account page (this invalidates the old set). Using a code sends you a notification.

**Sign-in activity.** Account page → *Recent sign-ins* shows your last 30 sign-ins and failed attempts with IP address and browser. An unexpected failure list is a sign someone is guessing your password.

**Discord and Slack.** Alerts page → *Send notifications*. Paste a webhook address (Discord: channel settings → Integrations → Webhooks; Slack: an Incoming Webhook). Only `discord.com`/`discordapp.com` and `hooks.slack.com` addresses are accepted. Messages never ping everyone. Up to 5 webhooks per user.

**Permission groups.** Users → *Permission groups*. A member of a group gets the group's permissions everywhere, not just on servers shared with them. Admin accounts always have every permission. Group members can never change an admin's password or role, or delete an admin, even with "Manage users".

**Themes and language.** Account page → *Appearance*. These choices are stored in your browser, so each device keeps its own setting.

## Good to know

- **Docker is used for servers that have a Docker image.** Eggs supply one (for example `eclipse-temurin:21-jre` for Minecraft). Memory, CPU and process limits are enforced for those servers. A server with no image runs as a plain process, so its limits are only partly enforced (see *Per-server limits*). Set an image on every server to get full isolation.
- **Docker group = root.** The `wings` user is in the `docker` group, which lets it control Docker and is equivalent to root. Keep Wings on machines you control.
- **Without Docker, servers on one node run as the same user** and can read each other's files. Use Docker mode for isolation.
- **Stopping Wings stops your servers** (gracefully, up to about 30 seconds each). Restarting the panel does not affect running servers.
- **Wings talks plain HTTP by default.** Keep it on a private network or firewall it to the panel's IP.
- **Admins are trusted:** the start command and egg downloads you configure run on the node.
- Passwords are at least 8 characters. Sessions last 7 days. After 10 failed logins from one IP in 5 minutes, further attempts are blocked for a while.

## Troubleshooting

| Symptom | Check |
|---|---|
| Node shows *offline* / "node is unreachable" | Is `wings` running? Right port and identical token on both sides? Firewall open to the panel's IP? |
| Server will not start | The console shows why: `could not start`, `port N is already in use`, or the program's own error |
| "this node has no free ports left" | Add more allocations under Nodes → Ports |
| "variable X has characters that are not allowed inside the start command" | Use only letters, digits and `_ . : / @ = , +` - in values used in the command, or read the value from the environment instead |
| Egg download fails | Wings' console for that server shows the reason (HTTP error, blocked private address, too large) |
| "mysql/mariadb command-line client is not installed" | Install `mariadb-client` on the panel machine |
| Emails never arrive | Settings → Send test shows the SMTP error; check the panel URL is set; look in spam |
| HTTPS certificate not issued | DNS (including a stray `AAAA` record), ports 80/443 blocked, or another web server on them. Caddy retries by itself; `journalctl -u caddy -n 40` |
| Cannot log in behind a proxy | `trust_proxy` must be `true`, and the proxy must send `X-Forwarded-Proto` and `X-Forwarded-Host` |
| Panel will not start | `journalctl -u stratus-panel -n 50`; it needs Node 22.5+ (`node -v`) |

## Run it by hand (for development)

```bash
mkdir -p /tmp/stratus && cd /tmp/stratus
echo '{"token":"devtoken","host":"127.0.0.1","port":9090,"data_dir":"/tmp/stratus/wings"}' > wings.json
echo '{"host":"127.0.0.1","port":8080,"data_dir":"/tmp/stratus/panel"}' > panel.json
WINGS_CONFIG=wings.json node /path/to/wings/wings.js &
echo 'devpassword' | STRATUS_CONFIG=panel.json node --no-warnings /path/to/panel/server.js --create-admin admin
STRATUS_CONFIG=panel.json node --no-warnings /path/to/panel/server.js --add-node dev http://127.0.0.1:9090 devtoken
STRATUS_CONFIG=panel.json node --no-warnings /path/to/panel/server.js      # open http://127.0.0.1:8080
```

## Status

**Tested** with automated checks against the real panel and Wings (a fake `mysql` client and fake SMTP servers stand in for those two): 138 API checks (permissions, eggs, allocations, port conflicts, downloads, API keys, databases, email over plain/STARTTLS/SSL, reset and invite flows, encryption at rest), 37 browser checks of the web UI, and an upgrade test from the previous version's database.

**Not tested:** the installer itself on a real server (systemd, package installation, the real Let's Encrypt request, MariaDB setup), a real MySQL/MariaDB server, a real mail provider, Docker mode, and ARM machines. Please try it on a spare server first (use Let's Encrypt staging for the HTTPS step).

**Server features limits:** history does not include player counts (needs a game-specific query); moving a server releases its extra ports; the crash and history settings live in the Settings tab, which only admins see.

**Not included (compared with Pterodactyl):** multi-node resource over-allocation limits, CPU and process limits without Docker, email verification, a separate client/application API split (API keys act as their owner instead). Translations cover only the navigation and main headings; the rest of the panel is English.
