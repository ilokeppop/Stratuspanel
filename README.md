<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=260&section=header&text=STRATUS%20PANEL&fontSize=76&fontAlignY=32&desc=Game%20Servers.%20Zero%20Bloat.&descAlignY=58&descSize=24&animation=fadeIn&fontColor=ffffff" width="100%"/>

<img src="https://img.shields.io/badge/Node-22.5%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
<img src="https://img.shields.io/badge/SQLite-Built%20in-003B57?style=for-the-badge&logo=sqlite&logoColor=white" />
<img src="https://img.shields.io/badge/Dependencies-Zero-2ECC71?style=for-the-badge" />
<img src="https://img.shields.io/badge/Eggs%20%26%20Nests-FF6B6B?style=for-the-badge" />
<img src="https://img.shields.io/badge/Ports-FF6B6B?style=for-the-badge" />
<img src="https://img.shields.io/badge/Limits-Memory%20CPU%20Disk-8A2BE2?style=for-the-badge" />
<img src="https://img.shields.io/badge/MySQL-Per%20Server-4479A1?style=for-the-badge&logo=mysql&logoColor=white" />

<br/>

**A Pterodactyl-style panel + Wings daemon in plain Node.js**
No PHP · No Redis · No Composer · No build step

<br/>

[⚡ Install](#-install) &nbsp;·&nbsp; [✨ Features](#-features) &nbsp;·&nbsp; [🥚 Eggs](#-eggs-and-nests) &nbsp;·&nbsp; [🔌 Ports](#-port-allocations) &nbsp;·&nbsp; [📏 Limits](#-per-server-limits) &nbsp;·&nbsp; [🗄️ Databases](#-databases)

</div>

---

> [!TIP]
> **TL;DR:** One Node process for the panel, one Wings daemon per machine, SQLite included. Eggs, ports, per-server limits, databases, API keys, email, crash recovery, cloning, moving, notifications and permission groups are built in.

### 🏗️ How it fits together

```text
 🌐 Browser ──HTTPS──> 🔒 Caddy (optional) ──> 🎛️ Panel ──HTTP + token──> 🪽 Wings (node 1)
                                                    │  │                └─> 🪽 Wings (node 2) ...
                                                🗄️ SQLite  └─ mysql client ─> MariaDB / MySQL
```

| Piece | Job |
| :--- | :--- |
| 🎛️ **Panel** | Web UI + API. Single process. Built-in SQLite. |
| 🪽 **Wings** | Runs servers, files, backups, ports and limits. |
| 🔒 **Caddy** | Optional. Free HTTPS, auto-renewed. |
| 🐳 **Docker** | Installed automatically with Wings. Required for isolation and limits. |
| 🗄️ **MySQL** | Optional. Per-server databases. |

---

## ✨ Features

<div align="center">

| 🎮 Servers | 📁 Files | 💾 Backups |
| :--- | :--- | :--- |
| Start · Stop · Restart · Kill | Browse · Edit · Upload | Create · Download · Restore |
| Live streamed console | Rename · Delete · New folder | `tar.gz` |
| CPU + Memory graphs | Jailed to server folder | 10 per server by default |

| 🥚 Eggs | 🔌 Ports | 📏 Per-Server Limits |
| :--- | :--- | :--- |
| Reusable templates | IP:port pools per node | Memory · CPU · Disk · PIDs |
| Start command + variables | Auto assign, extra ports | Docker + watchdog enforcement |
| Docker image + downloads | `{{PORT}}` in commands | Stats tab shows usage |

| 🛡️ Recovery | 🧬 Clone + Move | 📊 History |
| :--- | :--- | :--- |
| Auto-restart on crash | Clone stopped server | CPU + memory 1h to 7 days |
| Gives up after 5 in 1 hour | Move to another node | Sampled every minute |
| Email to owner | Extra ports released on move |  |

| 👥 People | 🔗 Sharing | 🔑 API + Email |
| :--- | :--- | :--- |
| Admin + user roles | 19 fine-grained permissions | `Bearer stk_...` keys |
| Permission groups | Presets: Full, Console, Read-only | Read-only + IP allow-list |
| TOTP 2FA + 8 recovery codes | Tabs follow permissions | SMTP reset + invites |

| 🔔 Notifications | 🎨 Themes | 🔒 Security |
| :--- | :--- | :--- |
| In-panel Alerts + badge | System · Dark · Light | Scrypt · CSRF · Strict CSP |
| Discord + Slack webhooks | 4 accent colours | Encrypted at rest |
| Crashes, moves, schedules | EN · ES · DE navigation | Sign-in activity log |

</div>

| ⏰ Schedules | 🐳 Docker |
| :--- | :--- |
| Every N minutes: power, command or backup | Installed automatically with Wings |
|  | Full isolation when server has an image |

---

## 📋 Requirements

- [x] 🐧 Linux + **systemd**: Debian/Ubuntu, Fedora/RHEL, Arch for installer
- [x] 🔑 Root for installation
- [x] 🟢 Node.js **22.5+** panel (installer sets it up) · Wings needs 18+
- [x] 📦 `tar` on every node
- [x] 🐳 **Docker** is installed for you whenever Wings is installed. Installer enables it at boot and checks it answers. Required for Wings isolation and for CPU, memory and process limits
- [ ] 🗄️ `mysql` / `mariadb` client on panel machine, only for per-server databases

---

## 📦 Install

> [!WARNING]
> Keep `install.sh`, `uninstall.sh`, `panel/` and `wings/` together in one folder.

```bash
sudo bash install.sh
```

Installer asks what to install (panel, Wings, or both), directories and ports, admin login, optional HTTPS and optional databases. Installing Wings always installs and enables Docker. When it finishes it prints the panel URL. 🎉

| What | Where |
| :--- | :--- |
| 🎛️ Panel code | `/opt/stratus/panel` |
| 🗄️ DB + key | `/var/lib/stratus/` (`stratus.db`, `secret.key`) |
| ⚙️ Panel config | `/etc/stratus/config.json` |
| 🪽 Wings code | `/opt/wings` |
| 🎮 Files / Backups | `/var/lib/wings/servers/<id>/data` · `/var/lib/wings/backups/<id>` |
| ⚙️ Wings config | `/etc/wings/config.json` |
| 🧩 Services | `stratus-panel` · `wings` |

> [!TIP]
> **Upgrading:** `sudo bash install.sh --update` - DB upgrades itself on first start, users/servers/nodes kept, node tokens encrypted, shared users keep previous access, starter eggs added.

<details>
<summary><b>🔒 HTTPS with Let's Encrypt - click to expand</b></summary>

<br/>

Answer **y**, give a domain. Installer sets up [Caddy](https://caddyserver.com) as reverse proxy. Cert from Let's Encrypt, auto-renewed. No cron.

Asks for: domain (e.g. `panel.example.com`), optional email for expiry notices, optional **staging** for a dry run (browsers warn, re-run with **n** for real cert).

**DNS check** runs before anything installs:

| Warning | Fix |
| :--- | :--- |
| No DNS records | Create an `A` record to this server |
| `A` points elsewhere | Let's Encrypt would check the wrong machine |
| `AAAA` does not match | #1 failure. Let's Encrypt prefers IPv6. Fix or delete it |
| Could not detect IP | Cannot verify automatically |

Press **r** re-check · **c** continue · **a** abort

> [!CAUTION]
> Cloudflare? Use **DNS only** (grey cloud) until cert is issued.

Also warns if nginx/Apache is on 80/443, offers to open `ufw`/`firewalld`, and verifies the cert was really issued.

```bash
journalctl -u caddy -n 40
```

Re-running only replaces `/etc/caddy/stratus.caddy`. Other sites untouched.

</details>

<details>
<summary><b>🖥️ Adding more nodes - click to expand</b></summary>

<br/>

Extra machine: installer → **Wings only** → it prints URL + token.
Panel → **Nodes → Add node** → paste them in.

> [!WARNING]
> Open Wings port `9090` **only to the panel IP**.

</details>

---

## 🚀 First steps

1. 🔐 Log in as admin
2. 🖥️ **Nodes** → check *online* → **Ports** → add `25565-25575`
3. 👥 **Users** → create accounts or invite by email
4. 🎮 **Servers → New server** → pick egg (*Minecraft Java*), owner, node. First free port auto-assigned
5. 📁 **Files** → upload jar → 💻 **Console** → **Start**

Optional stop command (`stop`) = clean shutdown. Without it: SIGTERM / `docker stop`.

---

## 🥚 Eggs and nests

An egg = a kind of server. Edit built-ins (Minecraft Java, Node.js, Python), create your own, import/export JSON.

**An egg has:**
- Start command with `{{PORT}}`, `{{SERVER_IP}}`, `{{MEMORY}}`, `{{SERVER_ID}}`, `{{JARFILE}}` etc.
- Optional Docker image + stop command
- Variables: `KEY`, label, default, editable? Also passed as env vars
- Optional downloads: `https://` URLs fetched once on create, e.g. `https://example.com/{{VERSION}}/server.jar`

Server gets its **own copy** of egg settings. Editing egg later never changes existing servers.

<details>
<summary><b>Rules for eggs - click to expand</b></summary>

- Values **inside start command** may only contain letters, digits and `_ . : / @ = , + -` so they cannot inject arguments. Others still work as env vars.
- Start commands are **not shell**. Quotes work, pipes and `&&` do not. Wrap: `sh -c '...'`
- Downloads: `https://` only, max 5 redirects, 1 GB default, **refuse private/loopback/link-local** addresses. `allow_private_downloads` in Wings config disables for testing.

</details>

---

## 🔌 Port allocations

**Nodes → Ports** → add ports, optionally bound to one IP.

- One **primary** port per server → `{{PORT}}` / `{{SERVER_PORT}}`
- Extra ports allowed, *Manage allocations* permission controls it
- No Docker: Wings **refuses to start** if port already in use
- Docker: each allocation published TCP + UDP
- No allocations? Still works, server just gets no port

---

## 📏 Per-server limits

| Limit | Setting | What it does | Enforced by |
| :--- | :--- | :--- | :--- |
| Memory | `memory` (MB) | Caps the server memory | Docker mode only (`-m`). Otherwise shown, not enforced |
| CPU | `cpu_limit` (100 = one core, 0 = none) | Caps CPU time | Docker mode only (`--cpus`). Without Docker it is **not enforced** |
| Disk | `disk_limit` (MB, 0 = none) | Caps files in server folder | Panel writes, uploads and imports refused when over. Wings watchdog checks every 30s and **stops** a running server that goes over |
| Processes | `pids_limit` (0 = none) | Caps number of processes | Docker mode (`--pids-limit`). Without Docker, Wings watchdog stops server when over |

**Notes:**
- Disk usage counts server folder only. Backups stored separately, not counted.
- A disk check can only see a file become too large when it is written. Watchdog catches the rest within about 30 seconds.
- Limits apply on next start. Disk limits apply immediately to panel writes.
- Stats tab shows current disk use against limit.
- Watchdog interval is `watch_interval_ms` in `/etc/wings/config.json` (default 30000).
- To enforce CPU and process limits without Docker, you need cgroups, which Stratus does not manage yet.

---

## 🗄️ Databases

1. Install MariaDB/MySQL (installer can do it) + panel account with `CREATE USER` + `GRANT OPTION`
2. **Settings → Database hosts → Test and add**
3. Server → **Databases** tab → create. Names like `s<serverid>_xxxx`, copy/rotate password, per-server limit in Settings

Panel uses `mysql`/`mariadb` CLI with password in a temp file only panel can read, deleted right after.

---## 🔗 Sharing and permissions

Server → **Sharing** → add user, tick permissions or pick preset: *Everything*, *Console + power*, *Read-only*, *Nothing*.

Tabs/buttons follow permissions, server enforces them too. Owners + admins always have everything.

**19 permissions:** console, each power action, files read/write/delete, backups, startup, network, schedules, databases, sharing.

---

## 🔑 API keys

**Account → API keys → Create.** Shown once, stored as hash only.

```bash
curl -H "Authorization: Bearer stk_..." https://panel.example.com/api/servers
curl -X POST -H "Authorization: Bearer stk_..." -H "Content-Type: application/json" \
     -d '{"action":"restart"}' https://panel.example.com/api/servers/SERVER_ID/power
```

Acts as owner. Read-only = `GET` only. Optional IP allow-list. Cannot change passwords, 2FA or other keys. 600 req/min per IP.

---

## 📧 Email

**Settings → Email:** set **panel URL** (used in links, must be real address), SMTP server, *Send test*. SSL/TLS, STARTTLS, plain supported. Refuses to send password over unencrypted remote connection.

You get: **Forgot password** (1-hour single-use link, username or email), **Invitations** (tick *Email an invitation link*), sharing notices.

Reset token lives in `#fragment`, never hits logs or `Referer`.

---

## 👤 Accounts, notifications and groups

<details>
<summary><b>🔑 Recovery codes + sign-in activity</b></summary>

**Recovery codes:** Turning on 2FA shows 8 codes once. Each signs you in one time if you lose your authenticator. Generate new ones on Account page (old set invalidated). Using a code sends you a notification.

**Sign-in activity:** Account → *Recent sign-ins* shows last 30 sign-ins and failed attempts with IP and browser. Unexpected failures = someone guessing your password.

</details>

<details>
<summary><b>🔔 Discord and Slack webhooks</b></summary>

Alerts page → *Send notifications*. Paste webhook (Discord: channel settings → Integrations → Webhooks; Slack: Incoming Webhook). Only `discord.com`/`discordapp.com` and `hooks.slack.com` accepted. Never pings everyone. Up to 5 per user.

Crashes, finished moves and clones, failed schedules and recovery-code use all notify the right person, in-panel and on Discord/Slack if set up.

</details>

<details>
<summary><b>👥 Permission groups + themes</b></summary>

**Permission groups:** Users → *Permission groups*. Members get group permissions everywhere, not just shared servers. Admins always have everything. Group members can never change an admin password/role or delete an admin, even with *Manage users*.

Group permissions: create servers, manage nodes, manage eggs, manage users, change settings, see all activity, full control of every server.

**Themes and language:** Account → *Appearance*. System/dark/light, 4 accent colours, English/Spanish/German for navigation and main headings. Stored in browser, per device.

</details>

---

## ⚙️ Configuration

**Panel** `/etc/stratus/config.json`

```json
{ "host": "127.0.0.1", "port": 8080, "data_dir": "/var/lib/stratus", "trust_proxy": true }
```

`trust_proxy: true` only behind reverse proxy.

**Wings** `/etc/wings/config.json`

```json
{ "token": "long-random-token", "host": "0.0.0.0", "port": 9090, "data_dir": "/var/lib/wings", "docker": true,
  "max_upload_mb": 512, "max_download_mb": 1024, "max_backups": 10,
  "tls": { "cert": "/path/fullchain.pem", "key": "/path/privkey.pem" } }
```

`tls` optional, panel must trust cert. Restart after edit:

```bash
sudo systemctl restart stratus-panel
sudo systemctl restart wings
```

---

## 🧰 CLI + Operations

```bash
P="sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings /opt/stratus/panel/server.js"

echo 'NEWPASSWORD' | $P --reset-password USERNAME
echo 'PASSWORD'    | $P --create-admin NEWADMIN
$P --add-node "Name" http://10.0.0.5:9090 TOKEN
$P --set-app-url https://panel.example.com
echo 'DBPASS' | $P --add-dbhost "Name" 127.0.0.1 3306 ADMIN_USER
```

```bash
journalctl -u stratus-panel -f
journalctl -u wings -f
sudo bash install.sh --update
sudo bash uninstall.sh
```

> [!CAUTION]
> **Backup panel:** stop it, copy whole `/var/lib/stratus/` including `secret.key`. Without key, encrypted tokens/passwords are unreadable.

---

## 💡 Good to know

- 🐳 **Docker is used for servers that have a Docker image.** Eggs supply one (e.g. `eclipse-temurin:21-jre` for Minecraft). Memory, CPU and process limits are enforced for those servers. A server with no image runs as a plain process, so its limits are only partly enforced (see Per-server limits). Set an image on every server to get full isolation.
- 🔓 **Docker group = root.** The `wings` user is in the `docker` group, which lets it control Docker and is equivalent to root. Keep Wings on machines you control.
- 🛑 **Without Docker, servers on one node run as same user** and can read each other files. Use Docker for isolation.
- 🛑 **Stopping Wings stops servers** gracefully (~30s each). Restarting panel does not affect running servers.
- 🌐 **Wings = plain HTTP by default.** Private network or firewall to panel IP only.
- 🔐 **Admins are trusted:** start command + egg downloads run on node.
- 🔑 Passwords 8+ chars · Sessions 7 days · 10 failed logins / 5 min = blocked.

---

## 🩺 Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| 🔴 Node offline / 502 | Wings running? Right port + same token? Firewall open to panel IP? |
| 🎮 Server will not start | Console shows why: `could not start`, `port N in use`, program error |
| 🔌 No free ports left | Nodes → Ports → add more |
| ⚠️ Variable characters not allowed | Use only letters, digits and `_ . : / @ = , + -` in command values, or use env var |
| ⬇️ Egg download fails | Check Wings console: HTTP error, blocked private IP, too large |
| 🗄️ mysql client not installed | Install `mariadb-client` on panel machine |
| 📧 Emails never arrive | Settings → Send test shows SMTP error, check panel URL, spam folder |
| 🔒 Cert not issued | DNS / stray `AAAA`, ports 80/443 blocked, other web server. `journalctl -u caddy -n 40` |
| 🔐 Cannot log in behind proxy | `trust_proxy: true` + proxy sends forwarded headers |
| 💥 Panel will not start | `journalctl -u stratus-panel -n 50` · `node -v` needs 22.5+ |

<details>
<summary><b>🧪 Run it by hand (dev)</b></summary>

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

</details>

---

## 📊 Status

✅ **Tested:** 138 API checks (permissions, eggs, allocations, port conflicts, downloads, API keys, databases, email plain/STARTTLS/SSL, reset/invite, encryption at rest) + 37 browser checks + upgrade test. Fake `mysql` + fake SMTP used for those two.

❗ **Tested On Ubuntu 24 and 26 only:** Installer on real server (systemd, packages, real Let's Encrypt, MariaDB setup), real MySQL, real mail provider, Docker mode, ARM.

> [!WARNING]
> Try it on a spare server first. Use staging for HTTPS.

**Limits:** History does not include player counts (needs game-specific query). Moving a server releases extra ports, primary port reassigned. Crash/history settings in Settings tab, admins only.

**Not included vs Pterodactyl:** Multi-node over-allocation limits, CPU and process limits without Docker, email verification, separate client/app API split (keys act as owner). Translations cover navigation and main headings only, rest is English.

---

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=130&section=footer&text=STRATUS%20PANEL&fontSize=32&fontColor=ffffff&desc=Lightweight.%20No%20dependencies.%20Just%20Node.&descSize=15" width="100%"/>

<img src="https://img.shields.io/badge/Built%20with-Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
<img src="https://img.shields.io/badge/Powered%20by-SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white" />
<img src="https://img.shields.io/badge/HTTPS%20by-Caddy-1F88C0?style=for-the-badge" />

</div>
