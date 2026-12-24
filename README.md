<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=240&section=header&text=STRATUS%20PANEL&fontSize=72&fontAlignY=34&desc=Lightweight%20Game%20Server%20Control%20Panel&descAlignY=60&descSize=22&animation=fadeIn&fontColor=ffffff" width="100%"/>

**Pterodactyl-style panel + Wings daemon. Plain Node.js. Zero dependencies.**

No PHP · No MySQL · No Redis · No Composer · No build step

<br/>

<img src="https://img.shields.io/badge/Node-22.5%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
<img src="https://img.shields.io/badge/Database-SQLite_built_in-003B57?style=for-the-badge&logo=sqlite&logoColor=white" />
<img src="https://img.shields.io/badge/Dependencies-Zero-2ECC71?style=for-the-badge" />
<img src="https://img.shields.io/badge/Docker-Optional-2496ED?style=for-the-badge&logo=docker&logoColor=white" />

<br/><br/>

[Install](#-install) · [Features](#-features) · [HTTPS](#-https-with-lets-encrypt) · [Troubleshooting](#-troubleshooting)

</div>

---

> [!TIP]
> **In one line:** One Node process for the panel, one daemon per machine for Wings, SQLite included. Clone, run the installer, done.

## 🏗️ Architecture

```text
 Browser ──HTTPS──> Caddy (optional) ──> Panel ──HTTP + token──> Wings (node 1)
                                           │                  └─> Wings (node 2) ...
                                       SQLite DB             runs game servers, files, backups
```

| Part | Role |
| :--- | :--- |
| 🎛️ **Panel** | Web UI + API. Single process. Built-in SQLite. |
| 🪽 **Wings** | Daemon on each machine. Runs servers, files, backups. |
| 🔒 **Caddy** | Optional reverse proxy for free HTTPS. |

---

## ✨ Features

| Area | What you get |
| :--- | :--- |
| 🎮 **Servers** | Start, stop, restart, kill. Live streamed console, command box, memory and CPU graphs. |
| 📁 **Files** | Browse, edit up to 512 KiB, upload, download, rename, delete, new folder. Jailed to the server folder. |
| 💾 **Backups** | Create, download, restore, delete. `tar.gz`, 10 per server by default. |
| ⏰ **Schedules** | Every N minutes: power action, console command, or backup. |
| 👥 **Users** | Admin and user roles. Admins create servers and nodes. Users see only their own servers. |
| 🔗 **Sharing** | Share console, files and backups. Not settings, schedules or sharing. |
| 🖥️ **Nodes** | Multiple machines with live health: version, load, free RAM. |
| 📋 **Activity** | Who did what, per server and global. |
| 🔒 **Security** | Scrypt hashing, optional TOTP 2FA, CSRF protection, login rate limiting, strict CSP, HttpOnly SameSite cookies. |
| 🐳 **Docker mode** | Optional. Each server in its own container with a real memory limit. |

---

## 📋 Requirements

- 🐧 Linux with **systemd**: Debian/Ubuntu, Fedora/RHEL, or Arch for the installer
- 🔑 Root access for installation
- 🟢 Node.js **22.5+** for the panel, installer sets this up. Wings needs Node 18+
- 📦 `tar` on every node, used for backups
- 🐳 Docker, only if you choose Docker mode

---

## 📦 Install

Keep `install.sh`, `uninstall.sh`, `panel/` and `wings/` together in one folder, then:

```bash
sudo bash install.sh
```

The installer asks what to install:

1. **Panel only**: the web UI and API
2. **Wings only**: a node that runs servers, for extra machines
3. **Both** on this machine

It then asks for directories, ports, the admin login, whether to use Docker, and whether you want **free HTTPS with Let's Encrypt**. When it finishes it prints the panel URL.

### 📍 Default locations

| What | Where |
| :--- | :--- |
| Panel code | `/opt/stratus/panel` |
| Panel database | `/var/lib/stratus/stratus.db` |
| Panel config | `/etc/stratus/config.json` |
| Wings code | `/opt/wings` |
| Server files | `/var/lib/wings/servers/<id>/data` |
| Backups | `/var/lib/wings/backups/<id>` |
| Wings config | `/etc/wings/config.json` |
| Services | `stratus-panel`, `wings` (systemd) |

---

## 🔒 HTTPS with Let's Encrypt

Answer **y** to the HTTPS question and give a domain name.

The installer sets up [Caddy](https://caddyserver.com) as a reverse proxy. Caddy gets a certificate from Let's Encrypt and renews it automatically. No cron job needed.

It will ask for:

- 🌐 **Domain name** that points at this server, for example `panel.example.com`
- 📧 **Email address** (optional): used for expiry warnings
- 🧪 **Staging mode** (optional): uses Let's Encrypt test servers, no rate limits. Browsers will warn, so use it only for a dry run, then re-run and answer **n** for the real certificate

### 🔍 DNS check

Before installing anything, the installer compares your domain DNS with this server public IP and warns you if they do not match:

| Warning | What it means |
| :--- | :--- |
| No DNS records | Create an `A` record pointing to this server |
| `A` record points elsewhere | Let's Encrypt would validate the wrong machine |
| `AAAA` record does not match | Most common failure. Let's Encrypt prefers IPv6. Fix or delete the `AAAA` record |
| Could not detect this server IP | The record cannot be verified automatically |

When there is a warning you can fix DNS and press **r** to re-check without restarting, **c** to continue anyway, or **a** to abort.

> [!CAUTION]
> Using Cloudflare? Set the record to **DNS only** (grey cloud) until the certificate is issued.

It also warns if another program (nginx, Apache) is already using port 80 or 443, offers to open them in `ufw` or `firewalld`, and at the end **checks that the certificate was really issued** and shows who issued it and when it expires.

If issuance fails, Caddy keeps retrying. Once DNS is fixed it succeeds on its own.

```bash
journalctl -u caddy -n 40
```

Re-running the installer replaces only the panel Caddy site (`/etc/caddy/stratus.caddy`). Your other Caddy sites are not touched.

---

## 🖥️ Adding more nodes

On the extra machine run the installer and choose **Wings only**. It prints a URL and a token.

In the panel, open **Nodes → Add node** and enter them.

> [!WARNING]
> Open Wings port 9090 by default **only to the panel IP address**.

---

## 🚀 First steps

1. 🔐 Log in with the admin account you created
2. 🖥️ **Nodes**: check your node shows *online*
3. 👥 **Users**: create accounts for your players or staff
4. 🎮 **Servers → New server**: pick owner and node, set memory limit, and give the **start command**:

```text
java -Xmx2G -jar server.jar nogui
```

5. 📁 **Files** → upload your server jar → 💻 **Console** → **Start**

The optional *stop command* (for example `stop`) is typed into the console for a clean shutdown. Without it, Wings sends SIGTERM (or `docker stop`).

---

## 💡 Good to know

> [!NOTE]
> **Start commands are not run through a shell.** Quotes work, but pipes, `&&` and `$VARIABLES` do not. If you need them, wrap the command: `sh -c 'cd plugins && ./run.sh'`

- 🧠 **Memory limits are only enforced in Docker mode.** Without Docker the limit is shown in the panel but not enforced. Enable Docker during install and set a **Docker image** on the server to enforce it. Servers without an image run as normal processes.
- 🛑 **Stopping Wings stops your servers** gracefully, up to about 30 seconds each. Restarting the panel does not affect running servers.
- 🌐 **Wings talks plain HTTP by default.** Keep it on a private network or firewall it to the panel IP. You can enable TLS in `/etc/wings/config.json`. Use a certificate the panel trusts, because it does not accept self-signed ones.
- 🔑 **Passwords:** minimum 8 characters. Sessions last 7 days. After 10 failed logins from one IP in 5 minutes, further attempts are blocked for a while.

---

## ⚙️ Configuration

### 🎛️ Panel: `/etc/stratus/config.json`

```json
{ "host": "127.0.0.1", "port": 8080, "data_dir": "/var/lib/stratus", "trust_proxy": true }
```

Set `trust_proxy` to `true` only when the panel sits behind a reverse proxy. The installer does this for the Caddy setup. It makes the panel trust `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`.

### 🪽 Wings: `/etc/wings/config.json`

```json
{
  "token": "long-random-token", "host": "0.0.0.0", "port": 9090,
  "data_dir": "/var/lib/wings", "docker": false,
  "max_upload_mb": 512, "max_backups": 10,
  "tls": { "cert": "/path/fullchain.pem", "key": "/path/privkey.pem" }
}
```

`tls` is optional. After editing either file, restart the service:

```bash
sudo systemctl restart stratus-panel
sudo systemctl restart wings
```

---

## 🧰 Command-line tools

Run these on the panel machine (adjust the path if you installed elsewhere):

```bash
P="sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings /opt/stratus/panel/server.js"

echo 'NEWPASSWORD' | $P --reset-password USERNAME        # reset a password
echo 'PASSWORD'    | $P --create-admin NEWADMIN           # create an admin
$P --add-node "Name" http://10.0.0.5:9090 TOKEN           # register a node
```

Passwords are read from standard input so they never appear in the process list.

If a user has lost their 2FA device, an admin can reset it in **Users → Reset 2FA**.

---

## 🛠️ Operations

```bash
journalctl -u stratus-panel -f      # panel logs
journalctl -u wings -f              # Wings logs
sudo bash install.sh --update       # install new code from this folder, keep all data
sudo bash uninstall.sh              # remove (asks before deleting data)
```

**Back up the panel:** stop it (`systemctl stop stratus-panel`), copy `/var/lib/stratus/` (the database uses WAL files, so copy the whole folder), then start it again. Game server files and their backups live on each node under the Wings data directory.

---

## 🩺 Troubleshooting

| Symptom | Check |
| :--- | :--- |
| Node shows *offline* | Is `wings` running? Does the URL include the right port? Is the token identical on both sides? Is the firewall open to the panel IP? |
| "node is unreachable" (502) | Same as above. The panel could not connect to Wings. |
| Server will not start | Open the console: Wings prints the reason (`could not start: ...`, or the program own error). Check the start command and that files exist. |
| Docker mode does nothing | Servers need a Docker image set. The `wings` user must be in the `docker` group (the installer does this). |
| HTTPS certificate not issued | Wrong or missing DNS (including a stray `AAAA` record), ports 80/443 blocked, or another web server on those ports. Fix it and Caddy retries by itself. Check `journalctl -u caddy -n 40`. |
| Cannot log in behind a proxy | Make sure `trust_proxy` is `true` and the proxy sends `X-Forwarded-Proto` and `X-Forwarded-Host`. |
| Panel will not start | `journalctl -u stratus-panel -n 50`. It needs Node 22.5+ (`node -v`). |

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

## 🔌 API in brief

The UI is a client of a JSON API under `/api` (cookie session plus an `X-CSRF-Token` header on every write). Wings has its own token-protected API used only by the panel.

- **Panel:** `/api/login`, `/api/me`, `/api/servers[/:id[/power|command|console|files|upload|download|backups|subusers|schedules]]`, `/api/nodes`, `/api/users`, `/api/activity`, `/api/account/...`
- **Wings:** `/health`, `/servers`, `/servers/:id[/power|command|console|files|upload|download|backups]`

---

## 📊 Status and limitations

**Tested:**

- Panel and Wings together over their full API: permissions, 2FA, CSRF, live console, file jail, upload/download, backups
- Web UI in a headless browser
- DNS-check logic against simulated DNS answers: correct, wrong, missing and stray IPv6 records, re-check menu, generated Caddy config
- Local benchmark on one CPU core: roughly 20,000 requests/second for session check and page load

**Not tested yet:**

- The installer itself on a real server (systemd, package installation, real Let's Encrypt request)
- Docker mode
- ARM machines

> [!WARNING]
> Please test on a spare server first, using staging mode for the HTTPS step.

**Not included (compared with Pterodactyl):** eggs/nests and port allocation, extra per-server databases, an application API with keys, fine-grained subuser permissions, email, 2FA recovery codes.

> [!CAUTION]
> Wings runs each server as a normal process under the `wings` user, so servers on the same node can read each other files unless you use Docker mode. Only give *admin* to people you trust: the start command you set for a server is executed on the node.

---

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=130&section=footer&text=STRATUS%20PANEL&fontSize=32&fontColor=ffffff&desc=Lightweight.%20No%20dependencies.%20Just%20Node.&descSize=15" width="100%"/>

</div>