# Stratus Panel

A lightweight game server control panel in the spirit of Pterodactyl: a web **panel** plus **Wings**, a daemon that runs the servers on each machine.

Both parts are plain Node.js with **no packages to install**: no PHP, MySQL, Redis, Composer or build step. The panel is one process with a built-in SQLite database.

```
 Browser ──HTTPS──> Caddy (optional) ──> Panel ──HTTP + token──> Wings (node 1)
                                           │                  └─> Wings (node 2) ...
                                       SQLite DB             runs game servers, files, backups
```

## Features

- **Servers:** start, stop, restart, kill; live console (streamed, not polled); command box; memory and CPU graphs
- **Files:** browse, edit (up to 512 KiB), upload, download, rename, delete, new folder; jailed to each server's folder
- **Backups:** create, download, restore, delete (`tar.gz`, 10 per server by default)
- **Scheduled actions:** every N minutes run a power action, a console command, or a backup
- **Users:** admin and user roles; admins create servers and nodes; users see only their own servers
- **Sharing:** give another user access to a server (console, files, backups; not settings, schedules or sharing)
- **Nodes:** multiple machines, each with live health (version, load, free RAM)
- **Activity log:** who did what, per server and global
- **Security:** scrypt password hashing, optional TOTP 2FA, CSRF protection, login rate limiting, strict CSP, HttpOnly SameSite cookies
- **Docker mode (optional):** each server in its own container with a real memory limit

## Requirements

- Linux with **systemd** (Debian/Ubuntu, Fedora/RHEL, or Arch for the installer)
- Root access for installation
- Node.js **22.5+** for the panel (the installer sets this up for you); Wings needs Node 18+
- `tar` on every node (used for backups)
- Docker, only if you choose Docker mode

## Install

Keep `install.sh`, `uninstall.sh`, `panel/` and `wings/` together in one folder, then:

```bash
sudo bash install.sh
```

The installer asks what to install:

1. **Panel only**: the web UI and API
2. **Wings only**: a node that runs servers (for extra machines)
3. **Both** on this machine

It then asks for directories, ports, the admin login, whether to use Docker, and whether you want **automatic HTTPS with Caddy** (needs a domain pointing at the server and ports 80 and 443 open). When it finishes it prints the panel URL.

Default locations:

| What | Where |
|---|---|
| Panel code | `/opt/stratus/panel` |
| Panel database | `/var/lib/stratus/stratus.db` |
| Panel config | `/etc/stratus/config.json` |
| Wings code | `/opt/wings` |
| Server files / backups | `/var/lib/wings/servers/<id>/data`, `/var/lib/wings/backups/<id>` |
| Wings config | `/etc/wings/config.json` |
| Services | `stratus-panel`, `wings` (systemd) |

### Adding more nodes

On the extra machine run the installer and choose **Wings only**. It prints a URL and a token. In the panel, open **Nodes → Add node** and enter them. Open Wings' port (9090 by default) **only to the panel's IP address**.

## First steps

1. Log in with the admin account you created.
2. **Nodes**: check your node shows *online*.
3. **Users**: create accounts for your players or staff.
4. **Servers → New server**: pick the owner and node, set the memory limit, and give the **start command**, for example:
   ```
   java -Xmx2G -jar server.jar nogui
   ```
5. Open the server → **Files** → upload your server jar → **Console** → **Start**.

The optional *stop command* (for example `stop`) is typed into the console for a clean shutdown. Without it, Wings sends SIGTERM (or `docker stop`).

## Good to know

- **Start commands are not run through a shell.** Quotes work, but pipes, `&&` and `$VARIABLES` do not. If you need them, wrap the command: `sh -c 'cd plugins && ./run.sh'`.
- **Memory limits are only enforced in Docker mode.** Without Docker the limit is shown in the panel but not enforced. To use Docker, enable it during install and set a **Docker image** on the server; servers without an image run as normal processes.
- **Stopping Wings stops your servers** (gracefully, up to about 30 seconds each). Restarting the panel does not affect running servers.
- **Wings talks plain HTTP by default.** Keep it on a private network or firewall it to the panel's IP. You can enable TLS in `/etc/wings/config.json` (see below); use a certificate the panel trusts, because it does not accept self-signed ones.
- **Passwords:** minimum 8 characters. Sessions last 7 days. After 10 failed logins from one IP in 5 minutes, further attempts are blocked for a while.

## Configuration

**Panel** (`/etc/stratus/config.json`):

```json
{ "host": "127.0.0.1", "port": 8080, "data_dir": "/var/lib/stratus", "trust_proxy": true }
```

Set `trust_proxy` to `true` only when the panel sits behind a reverse proxy (the installer does this for the Caddy setup). It makes the panel trust `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`.

**Wings** (`/etc/wings/config.json`):

```json
{
  "token": "long-random-token", "host": "0.0.0.0", "port": 9090,
  "data_dir": "/var/lib/wings", "docker": false,
  "max_upload_mb": 512, "max_backups": 10,
  "tls": { "cert": "/path/fullchain.pem", "key": "/path/privkey.pem" }
}
```

`tls` is optional. After editing either file, restart the service: `sudo systemctl restart stratus-panel` or `sudo systemctl restart wings`.

## Command-line tools

Run these on the panel machine (adjust the path if you installed elsewhere):

```bash
P="sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings /opt/stratus/panel/server.js"

echo 'NEWPASSWORD' | $P --reset-password USERNAME        # reset a password
echo 'PASSWORD'    | $P --create-admin NEWADMIN           # create an admin
$P --add-node "Name" http://10.0.0.5:9090 TOKEN           # register a node
```

Passwords are read from standard input so they never appear in the process list. If a user has lost their 2FA device, an admin can reset it in **Users → Reset 2FA**.

## Operations

```bash
journalctl -u stratus-panel -f      # panel logs
journalctl -u wings -f              # Wings logs
sudo bash install.sh --update       # install new code from this folder, keep all data
sudo bash uninstall.sh              # remove (asks before deleting data)
```

**Back up the panel:** stop it (`systemctl stop stratus-panel`), copy `/var/lib/stratus/` (the database uses WAL files, so copy the whole folder), then start it again. Game server files and their backups live on each node under Wings' data directory.

## Troubleshooting

| Symptom | Check |
|---|---|
| Node shows *offline* | Is `wings` running? Does the URL include the right port? Is the token identical on both sides? Is the firewall open to the panel's IP? |
| "node is unreachable" (502) | Same as above; the panel could not connect to Wings |
| Server will not start | Open the console: Wings prints the reason (`could not start: ...`, or the program's own error). Check the start command and that the files exist |
| Docker mode does nothing | Servers need a Docker image set; the `wings` user must be in the `docker` group (the installer does this) |
| Cannot log in behind a proxy | Make sure `trust_proxy` is `true` and the proxy sends `X-Forwarded-Proto` and `X-Forwarded-Host` |
| Panel will not start | `journalctl -u stratus-panel -n 50`; it needs Node 22.5+ (`node -v`) |

## Run it by hand (for development)

```bash
mkdir -p /tmp/stratus && cd /tmp/stratus
echo '{"token":"devtoken","host":"127.0.0.1","port":9090,"data_dir":"/tmp/stratus/wings"}' > wings.json
echo '{"host":"127.0.0.1","port":8080,"data_dir":"/tmp/stratus/panel"}' > panel.json

WINGS_CONFIG=wings.json node /path/to/wings/wings.js &
echo 'devpassword' | STRATUS_CONFIG=panel.json node --no-warnings /path/to/panel/server.js --create-admin admin
STRATUS_CONFIG=panel.json node --no-warnings /path/to/panel/server.js --add-node dev http://127.0.0.1:9090 devtoken
STRATUS_CONFIG=panel.json node --no-warnings /path/to/panel/server.js
# open http://127.0.0.1:8080
```

## API in brief

The UI is a client of a JSON API under `/api` (cookie session plus an `X-CSRF-Token` header on every write). Wings has its own token-protected API used only by the panel.

- Panel: `/api/login`, `/api/me`, `/api/servers[/:id[/power|command|console|files|upload|download|backups|subusers|schedules]]`, `/api/nodes`, `/api/users`, `/api/activity`, `/api/account/...`
- Wings: `/health`, `/servers`, `/servers/:id[/power|command|console|files|upload|download|backups]`

## Status and limitations

**Tested:** the panel and Wings together over their full API (permissions, 2FA, CSRF, live console, file jail, upload/download, backups), and the web UI in a headless browser. A local benchmark on one CPU core reached roughly 20,000 requests/second for the session check and page load.

**Not tested:** the installer itself on a real server (systemd, package installation, Caddy setup), Docker mode, and ARM machines. Please test on a spare server first.

**Not included (compared with Pterodactyl):** eggs/nests and port allocation, extra per-server databases, an application API with keys, fine-grained subuser permissions, email, 2FA recovery codes.

Wings runs each server as a normal process under the `wings` user, so servers on the same node can read each other's files unless you use Docker mode. Only give *admin* to people you trust: the start command you set for a server is executed on the node.
