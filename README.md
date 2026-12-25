<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=240&section=header&text=STRATUS%20PANEL&fontSize=72&fontAlignY=34&desc=Lightweight%20Game%20Server%20Control%20Panel&descAlignY=60&descSize=22&animation=fadeIn&fontColor=ffffff" width="100%"/>

**Pterodactyl-style panel + Wings daemon. Plain Node.js. Zero dependencies.**

No PHP · No MySQL required · No Redis · No Composer · No build step

<br/>

<img src="https://img.shields.io/badge/Node-22.5%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
<img src="https://img.shields.io/badge/Database-SQLite_built_in-003B57?style=for-the-badge&logo=sqlite&logoColor=white" />
<img src="https://img.shields.io/badge/Dependencies-Zero-2ECC71?style=for-the-badge" />
<img src="https://img.shields.io/badge/Docker-Optional-2496ED?style=for-the-badge&logo=docker&logoColor=white" />
<img src="https://img.shields.io/badge/MySQL-Per_Server-4479A1?style=for-the-badge&logo=mysql&logoColor=white" />

<br/><br/>

[Install](#-install) · [Features](#-features) · [Eggs](#-eggs-and-nests) · [Ports](#-port-allocations) · [Databases](#-databases) · [API Keys](#-api-keys) · [Troubleshooting](#-troubleshooting)

</div>

---

> [!TIP]
> **In one line:** One Node process for the panel, one daemon per machine for Wings, SQLite included. Eggs, ports, per-server databases, API keys and email built in.

## 🏗️ Architecture

```text
 Browser ──HTTPS──> Caddy (optional) ──> Panel ──HTTP + token──> Wings (node 1)
                                           │  │                └─> Wings (node 2) ...
                                       SQLite  └─ mysql client ─> MariaDB/MySQL (per-server databases)
```

| Part | Role |
| :--- | :--- |
| 🎛️ **Panel** | Web UI + API. Single process. Built-in SQLite. |
| 🪽 **Wings** | Daemon on each machine. Runs servers, files, backups, ports. |
| 🔒 **Caddy** | Optional reverse proxy for free HTTPS. |
| 🗄️ **MariaDB/MySQL** | Optional. Per-server databases, only if you want them. |

---

## ✨ Features

### 🎮 Servers

| Feature | Details |
| :--- | :--- |
| Power | Start, stop, restart, kill. Live streamed console, command box, memory and CPU graphs. |
| 🥚 Eggs and nests | Reusable templates: start command, Docker image, variables, optional file downloads. Import and export as JSON. |
| 🔌 Port allocations | Per-node pools of IP:port, automatic assignment, extra ports per server, `{{PORT}}` in commands, published in Docker mode, port already in use check. |
| ⚙️ Startup variables | Users can edit the variables an egg marks as editable. |
| 📁 Files | Browse, edit, upload, download, rename, delete. Jailed to the server folder. |
| 💾 Backups | Create, download, restore, delete. |
| ⏰ Schedules | Every N minutes: power action, console command, or backup. |
| 🗄️ Databases | Each server can create MySQL/MariaDB databases. Generated credentials, password rotation, per-server limit. |

### 👥 People and access

| Feature | Details |
| :--- | :--- |
| Roles | Admin and user. Admins create servers, nodes, eggs, users. |
| 🔗 Fine-grained sharing | Give another user exactly the permissions you choose. 19 permissions: console, each power action, files read/write/delete, backups, startup, network, schedules, databases, sharing. |
| 🔑 API keys | Automate with `Authorization: Bearer stk_...`. Full or read-only, optional IP allow-list. |
| 📧 Email (SMTP) | Password-reset links, user invitations, sharing notices. |
| 🔒 Security | Scrypt hashing, optional TOTP 2FA, CSRF protection, login rate limiting, strict CSP. |
| 🛡️ Encrypted at rest | Node tokens, database passwords and the SMTP password are encrypted. |

---

## 📋 Requirements

- 🐧 Linux with **systemd**: Debian/Ubuntu, Fedora/RHEL, or Arch for the installer
- 🔑 Root access for installation
- 🟢 Node.js **22.5+** for the panel, installer sets this up. Wings needs Node 18+
- 📦 `tar` on every node, used for backups
- 🐳 Docker, only if you choose Docker mode
- 🗄️ A `mysql` or `mariadb` command-line client on the panel machine, only if you want per-server databases. The installer can set this up.

---

## 📦 Install

Keep `install.sh`, `uninstall.sh`, `panel/` and `wings/` together in one folder, then:

```bash
sudo bash install.sh
```

The installer asks what to install (panel, Wings, or both), directories and ports, the admin login, optional HTTPS, optional databases, and whether to use Docker. When it finishes it prints the panel URL.

| What | Where |
| :--- | :--- |
| Panel code | `/opt/stratus/panel` |
| Panel database + encryption key | `/var/lib/stratus/` (`stratus.db`, `secret.key`) |
| Panel config | `/etc/stratus/config.json` |
| Wings code | `/opt/wings` |
| Server files / backups | `/var/lib/wings/servers/<id>/data`, `/var/lib/wings/backups/<id>` |
| Wings config | `/etc/wings/config.json` |
| Services | `stratus-panel`, `wings` (systemd) |

> [!TIP]
> **Upgrading:** Run `sudo bash install.sh --update`. The database upgrades itself on first start: users, servers and nodes are kept, node tokens get encrypted, shared users keep their previous access, and the starter eggs are added.

### 🔒 HTTPS with Let's Encrypt

Answer **y** to the HTTPS question and give a domain name.

The installer sets up [Caddy](https://caddyserver.com), which gets a certificate from Let's Encrypt and renews it automatically. It asks for a domain, an optional email for expiry notices, and whether to use Let's Encrypt **staging** (test certificates with no rate limits; browsers will warn) for a dry run.

**DNS check:** Before installing anything, the installer compares your domain DNS with this server public IP and warns you:

| Warning | What it means |
| :--- | :--- |
| No DNS records | Create an `A` record pointing to this server |
| `A` record points elsewhere | Let's Encrypt would validate the wrong machine |
| `AAAA` record does not match | Most common failure. Let's Encrypt prefers IPv6. Fix or delete the `AAAA` record |
| Could not detect this server IP | The record cannot be verified automatically |

After a warning you can fix DNS and press **r** to re-check, **c** to continue anyway, or **a** to abort.

> [!CAUTION]
> With Cloudflare, use **DNS only** (grey cloud) until the certificate is issued.

The installer also warns if something else is on port 80/443, offers to open them in `ufw`/`firewalld`, and at the end checks that the certificate was really issued. If it was not, Caddy keeps retrying.

```bash
journalctl -u caddy -n 40
```

### 🖥️ Adding more nodes

On the extra machine run the installer and choose **Wings only**. It prints a URL and a token.

In the panel, open **Nodes → Add node** and enter them.

> [!WARNING]
> Open Wings port 9090 by default **only to the panel IP address**.

---

## 🚀 First steps

1. 🔐 Log in with the admin account you created.
2. 🖥️ **Nodes:** check your node is *online*, then click **Ports** and add allocations, for example `25565-25575`.
3. 👥 **Users:** create accounts, or invite people by email once email is set up.
4. 🎮 **Servers → New server:** pick an **egg** (for example *Minecraft / Java Edition*), the owner and node. The first free port is assigned automatically.
5. 📁 **Files** → upload your server jar → 💻 **Console** → **Start**.

The optional stop command (for example `stop`) is typed into the console for a clean shutdown. Without it, Wings sends SIGTERM (or `docker stop`).

---

## 🥚 Eggs and nests

An egg describes a kind of server. Under **Eggs** you can edit the built-in ones (Minecraft Java, Node.js, Python), create your own, and import/export them as JSON to share.

An egg has:

- a **start command**, which may contain placeholders: `{{PORT}}`, `{{SERVER_IP}}`, `{{MEMORY}}`, `{{SERVER_ID}}` and your own variables such as `{{JARFILE}}`
- an optional **Docker image** and **stop command**
- **variables**: a `KEY`, label, default value and whether users may edit it. Every variable is also passed to the process as an environment variable
- optional **downloads**: `https://` URLs fetched once when a server is created, for example the server jar. URLs and paths may use variables, e.g. `https://example.com/{{VERSION}}/server.jar`

A server gets its **own copy** of the egg settings when created, so editing an egg later never changes existing servers.

**Rules to know:**

- Values used **inside the start command** may only contain letters, digits and `_ . : / @ = , + -`, so a value can never inject extra arguments. Anything else is still available as an environment variable.
- Start commands are **not run through a shell**; quotes work, pipes and `&&` do not. Wrap with `sh -c '...'` if you need them (`$VARIABLES` then work inside the quotes).
- Downloads only accept `https://`, follow at most 5 redirects, are size-limited (1 GB by default), and **refuse private, loopback and link-local addresses** so an egg cannot be used to probe your internal network. `allow_private_downloads` in Wings config turns that off for testing.

---

## 🔌 Port allocations

Under **Nodes → Ports**, add ports to a node, optionally bound to one IP (default: all addresses).

Servers use one **primary** allocation, available as `{{PORT}}` / `{{SERVER_PORT}}`, and can have extra ones. Users with the *Manage allocations* permission can add, remove and switch. An allocation belongs to one server at a time.

- Without Docker, Wings **refuses to start** a server whose port is already in use on the machine.
- With Docker, each allocation is published for TCP and UDP.
- Nodes without any allocations still work; servers just get no port.

---

## 🗄️ Databases

1. Install MariaDB/MySQL somewhere (the installer can do it on the panel machine) and make an account for the panel with `CREATE USER` and `GRANT OPTION` rights.
2. **Settings → Database hosts → Test and add.** The panel checks the credentials before saving.
3. Users with the right permission open a server **Databases** tab and create databases. Names and passwords are generated (`s<serverid>_xxxx`), the password is shown with copy/rotate buttons, and each server has a limit (admins can change it in the server Settings).

The panel talks to the database through the `mysql`/`mariadb` command-line client, with the admin password given in a temporary file that only the panel can read and that is deleted right after.

---

## 🔗 Sharing and permissions

On a server **Sharing** tab, add a username and tick what they may do, or use a preset (*Everything*, *Console + power*, *Read-only*, *Nothing*). Permissions can be changed later.

The tabs and buttons a user sees follow their permissions, and the server enforces them too. Owners and admins can always do everything.

---

## 🔑 API keys

**Account → API keys → Create key.** The key is shown once.

```bash
curl -H "Authorization: Bearer stk_..." https://panel.example.com/api/servers
curl -X POST -H "Authorization: Bearer stk_..." -H "Content-Type: application/json" \
     -d '{"action":"restart"}' https://panel.example.com/api/servers/SERVER_ID/power
```

A key acts as its owner: a normal user key sees their servers, an admin key can use the admin endpoints. **Read-only** keys can only use `GET`. Keys can be limited to specific IP addresses, cannot change passwords, 2FA or other keys, and are stored only as hashes. Keys are limited to 600 requests per minute per IP.

---

## 📧 Email

**Settings → Email:** Set the **panel URL** (used inside emailed links, so it must be the address people really use), your SMTP server, and press *Send test*. SSL/TLS, STARTTLS and plain are supported; the panel refuses to send a password over an unencrypted connection to a remote server.

Then you get:

- **Forgot password** on the login page (one-hour, single-use link; works with username or email)
- **Invitations:** when creating a user, tick *Email an invitation link*; they choose their own password
- A notice when someone is given access to a server

Reset links put the token in the `#fragment` so it never reaches server logs or `Referer` headers.

---

## ⚙️ Configuration

**Panel** (`/etc/stratus/config.json`):

```json
{ "host": "127.0.0.1", "port": 8080, "data_dir": "/var/lib/stratus", "trust_proxy": true }
```

Set `trust_proxy` to `true` only behind a reverse proxy (the installer does this for the Caddy setup).

**Wings** (`/etc/wings/config.json`):

```json
{ "token": "long-random-token", "host": "0.0.0.0", "port": 9090, "data_dir": "/var/lib/wings", "docker": false,
  "max_upload_mb": 512, "max_download_mb": 1024, "max_backups": 10,
  "tls": { "cert": "/path/fullchain.pem", "key": "/path/privkey.pem" } }
```

`tls` is optional (use a certificate the panel trusts). Restart after editing:

```bash
sudo systemctl restart stratus-panel
sudo systemctl restart wings
```

---

## 🧰 Command-line tools

```bash
P="sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings /opt/stratus/panel/server.js"

echo 'NEWPASSWORD' | $P --reset-password USERNAME
echo 'PASSWORD'    | $P --create-admin NEWADMIN
$P --add-node "Name" http://10.0.0.5:9090 TOKEN
$P --set-app-url https://panel.example.com
echo 'DBPASS' | $P --add-dbhost "Name" 127.0.0.1 3306 ADMIN_USER
```

Passwords are read from standard input so they never appear in the process list.

---

## 🛠️ Operations

```bash
journalctl -u stratus-panel -f
journalctl -u wings -f
sudo bash install.sh --update
sudo bash uninstall.sh
```

**Back up the panel:** Stop it (`systemctl stop stratus-panel`) and copy `/var/lib/stratus/`.

> [!CAUTION]
> Keep `secret.key` with the database. Without it the encrypted values (node tokens, database and SMTP passwords) cannot be read.

Game server files and backups live on each node under the Wings data directory.

---

## 💡 Good to know

- 🧠 **Memory limits are only enforced in Docker mode.** Without Docker the limit is shown but not enforced. Enable Docker at install and give the server a **Docker image** (eggs can supply one); servers without an image run as normal processes.
- 🔓 **Without Docker, servers on one node run as the same user** and can read each other files. Use Docker mode for isolation.
- 🛑 **Stopping Wings stops your servers** gracefully, up to about 30 seconds each. Restarting the panel does not affect running servers.
- 🌐 **Wings talks plain HTTP by default.** Keep it on a private network or firewall it to the panel IP.
- 🔐 **Admins are trusted:** the start command and egg downloads you configure run on the node.
- 🔑 Passwords are at least 8 characters. Sessions last 7 days. After 10 failed logins from one IP in 5 minutes, further attempts are blocked for a while.

---

## 🩺 Troubleshooting

| Symptom | Check |
| :--- | :--- |
| Node shows *offline* / "node is unreachable" | Is `wings` running? Right port and identical token on both sides? Firewall open to the panel IP? |
| Server will not start | The console shows why: `could not start`, `port N is already in use`, or the program own error. |
| "this node has no free ports left" | Add more allocations under Nodes → Ports. |
| "variable X has characters that are not allowed inside the start command" | Use only letters, digits and `_ . : / @ = , + -` in values used in the command, or read the value from the environment instead. |
| Egg download fails | Wings console for that server shows the reason (HTTP error, blocked private address, too large). |
| "mysql/mariadb command-line client is not installed" | Install `mariadb-client` on the panel machine. |
| Emails never arrive | Settings → Send test shows the SMTP error; check the panel URL is set; look in spam. |
| HTTPS certificate not issued | DNS (including a stray `AAAA` record), ports 80/443 blocked, or another web server on them. Caddy retries by itself; `journalctl -u caddy -n 40`. |
| Cannot log in behind a proxy | `trust_proxy` must be `true`, and the proxy must send `X-Forwarded-Proto` and `X-Forwarded-Host`. |
| Panel will not start | `journalctl -u stratus-panel -n 50`; it needs Node 22.5+ (`node -v`). |

---

## 🧪 Run it by hand (for development)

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

---

## 📊 Status and limitations

**Tested:** With automated checks against the real panel and Wings (a fake `mysql` client and fake SMTP servers stand in for those two): 138 API checks (permissions, eggs, allocations, port conflicts, downloads, API keys, databases, email over plain/STARTTLS/SSL, reset and invite flows, encryption at rest), 37 browser checks of the web UI, and an upgrade test from the previous version database.

**Not tested:** The installer itself on a real server (systemd, package installation, the real Let's Encrypt request, MariaDB setup), a real MySQL/MariaDB server, a real mail provider, Docker mode, and ARM machines.

> [!WARNING]
> Please try it on a spare server first (use Let's Encrypt staging for the HTTPS step).

**Not included (compared with Pterodactyl):** Multi-node resource over-allocation limits, per-server resource limits beyond memory, email verification, 2FA recovery codes, a separate client/application API split (API keys act as their owner instead).

---

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=130&section=footer&text=STRATUS%20PANEL&fontSize=32&fontColor=ffffff&desc=Lightweight.%20No%20dependencies.%20Just%20Node.&descSize=15" width="100%"/>

</div>
