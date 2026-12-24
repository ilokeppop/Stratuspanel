<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=260&section=header&text=STRATUS%20PANEL&fontSize=78&fontAlignY=32&desc=Lightweight%20Game%20Server%20Control%20Panel&descAlignY=58&descSize=24&animation=fadeIn&fontColor=ffffff" width="100%"/>

### ⚡ No PHP. No MySQL. No Redis. No Build Step. Just Node. ⚡

<img src="https://img.shields.io/badge/Node-22.5%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
<img src="https://img.shields.io/badge/SQLite-Built_In-003B57?style=for-the-badge&logo=sqlite&logoColor=white" />
<img src="https://img.shields.io/badge/Dependencies-0-2ECC71?style=for-the-badge" />
<img src="https://img.shields.io/badge/Docker-Optional-2496ED?style=for-the-badge&logo=docker&logoColor=white" />
<img src="https://img.shields.io/badge/Performance-20k_req%2Fs-FF6B6B?style=for-the-badge" />

<br/><br/>

**A Pterodactyl-style panel + Wings daemon, in plain Node.js.**
One process. One SQLite DB. Zero bloat.

[🚀 Quick Install](#-install) · [✨ Features](#-features) · [🔒 HTTPS](#-https-with-lets-encrypt) · [🩺 Troubleshooting](#-troubleshooting)

</div>

---

> [!TIP]
> **TL;DR:** Clone it, run `sudo bash install.sh`, answer a few questions, done. You get a panel, a Wings node, and free HTTPS if you want it.

## 🏗️ How It Works

```text
 🌐 Browser ──HTTPS──> 🔒 Caddy (optional) ──> 🎛️ Panel ──HTTP + token──> 🪽 Wings (node 1)
                                                    │                   └─> 🪽 Wings (node 2) ...
                                                🗄️ SQLite DB       🎮 runs servers, files, backups
```

| Part | Job |
| :--- | :--- |
| 🎛️ **Panel** | Web UI + API. Single Node process. Built-in SQLite. |
| 🪽 **Wings** | Daemon on each machine. Runs the actual servers. |
| 🔒 **Caddy** | Optional reverse proxy. Free HTTPS, auto-renewed. |

---

## ✨ Features

<div align="center">

| 🎮 Servers | 📁 Files | 💾 Backups |
| :--- | :--- | :--- |
| Start / stop / restart / kill | Browse, edit up to 512 KiB | Create, download, restore |
| Live streamed console | Upload, download, rename | `tar.gz`, 10 per server |
| Command box + graphs | Delete, new folder | One click restore |

| ⏰ Schedules | 👥 Users + Sharing | 🖥️ Nodes |
| :--- | :--- | :--- |
| Every N minutes | Admin + user roles | Multiple machines |
| Power action | Users see only their own | Live health: load, RAM |
| Console command | Share console/files/backups | Version + status |

</div>

| 🔒 Security | 🐳 Docker Mode |
| :--- | :--- |
| Scrypt hashing, optional TOTP 2FA | Optional, per-server containers |
| CSRF protection, rate limiting | Real memory limits |
| Strict CSP, HttpOnly SameSite cookies | Only when you enable it |

---

## ⚖️ Stratus vs The Heavy Stack

|  | ☁️ Stratus | 🦖 Pterodactyl-style |
| :--- | :--- | :--- |
| Stack | Node only | PHP + MySQL + Redis + Composer |
| Install | `bash install.sh` | Long manual setup |
| Database | Built-in SQLite | Separate MySQL server |
| Build step | None | Yes |
| Footprint | Tiny | Heavy |

> [!IMPORTANT]
> Stratus is not a Pterodactyl clone with eggs and nests. It is a lean alternative: panel + Wings, nothing else to babysit.

---

## 📋 Requirements

- 🐧 **Linux + systemd**: Debian/Ubuntu, Fedora/RHEL, or Arch for the installer
- 🔑 **Root** for installation
- 🟢 **Node.js 22.5+** for the panel. Installer sets it up. Wings needs 18+
- 📦 **`tar`** on every node, for backups
- 🐳 **Docker** only if you pick Docker mode

---

## 📦 Install

> [!WARNING]
> Keep `install.sh`, `uninstall.sh`, `panel/` and `wings/` together in one folder.

```bash
sudo bash install.sh
```

The installer asks:

1. 🎛️ **Panel only**: web UI + API
2. 🪽 **Wings only**: node for extra machines
3. 🚀 **Both** on this machine

Then: directories, ports, admin login, Docker on/off, and **free HTTPS with Let's Encrypt**.

When it finishes, it prints your panel URL. 🎉

### 📍 Default Locations

| What | Where |
| :--- | :--- |
| 🎛️ Panel code | `/opt/stratus/panel` |
| 🗄️ Panel database | `/var/lib/stratus/stratus.db` |
| ⚙️ Panel config | `/etc/stratus/config.json` |
| 🪽 Wings code | `/opt/wings` |
| 🎮 Server files | `/var/lib/wings/servers/<id>/data` |
| 💾 Backups | `/var/lib/wings/backups/<id>` |
| ⚙️ Wings config | `/etc/wings/config.json` |
| 🧩 Services | `stratus-panel`, `wings` |

---

## 🔒 HTTPS with Let's Encrypt

Answer **y** and give a domain. Done.

[Caddy](https://caddyserver.com) becomes your reverse proxy, gets a cert from Let's Encrypt, and renews it automatically. No cron. No certbot babysitting.

It asks for:

- 🌐 **Domain** pointing at this server, e.g. `panel.example.com`
- 📧 **Email** (optional) for expiry warnings
- 🧪 **Staging mode** (optional) for a dry run. Browsers will warn. Re-run with **n** for the real cert.

### 🔍 DNS Check

Before installing anything, it checks your DNS against this server IP:

| Warning | Fix |
| :--- | :--- |
| No DNS records | Create an `A` record to this server |
| `A` points elsewhere | Let's Encrypt would check the wrong machine |
| `AAAA` does not match | #1 failure cause. Let's Encrypt prefers IPv6. Fix or delete it |
| Could not detect IP | Cannot verify automatically |

Press **r** to re-check, **c** to continue anyway, **a** to abort.

> [!CAUTION]
> Using Cloudflare? Set the record to **DNS only** (grey cloud) until the cert is issued.

It also warns if nginx/Apache is on 80/443, offers to open `ufw`/`firewalld`, and **verifies the cert was really issued**, who issued it, and when it expires.

```bash
journalctl -u caddy -n 40
```

Re-running only replaces `/etc/caddy/stratus.caddy`. Your other Caddy sites stay untouched.

---

## 🖥️ Adding More Nodes

On the extra machine: run installer, pick **Wings only**. It prints a URL + token.

In the panel: **Nodes -> Add node** -> paste them in.

> [!WARNING]
> Open Wings port `9090` **only to the panel IP**. Never to the whole internet.

---

## 🚀 First Steps

1. 🔐 Log in as admin
2. 🖥️ **Nodes**: confirm it shows *online*
3. 👥 **Users**: create player/staff accounts
4. 🎮 **Servers -> New server**: owner, node, memory limit, start command:

```text
java -Xmx2G -jar server.jar nogui
```

5. 📁 **Files** -> upload jar -> 💻 **Console** -> **Start**

Optional stop command (`stop`) gives a clean shutdown. Without it, Wings sends SIGTERM or `docker stop`.

---

## 💡 Good to Know

> [!NOTE]
> **No shell in start commands.** Quotes work, pipes, `&&` and `$VARIABLES` do not. Wrap it: `sh -c 'cd plugins && ./run.sh'`

- 🧠 **Memory limits only enforced in Docker mode.** Without Docker they are display only. Enable Docker + set a Docker image to enforce them.
- 🛑 **Stopping Wings stops servers** gracefully, up to ~30s each. Restarting the panel does not touch running servers.
- 🌐 **Wings is plain HTTP by default.** Keep it private or firewall it to the panel IP. TLS is optional in config, and the panel does not accept self-signed certs.
- 🔑 **Passwords:** min 8 chars. Sessions last 7 days. 10 failed logins from one IP in 5 minutes = temporary block.

---

## ⚙️ Configuration

### 🎛️ Panel: `/etc/stratus/config.json`

```json
{ "host": "127.0.0.1", "port": 8080, "data_dir": "/var/lib/stratus", "trust_proxy": true }
```

`trust_proxy: true` only behind a reverse proxy. It trusts `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`.

### 🪽 Wings: `/etc/wings/config.json`

```json
{
  "token": "long-random-token", "host": "0.0.0.0", "port": 9090,
  "data_dir": "/var/lib/wings", "docker": false,
  "max_upload_mb": 512, "max_backups": 10,
  "tls": { "cert": "/path/fullchain.pem", "key": "/path/privkey.pem" }
}
```

`tls` is optional. Restart after editing:

```bash
sudo systemctl restart stratus-panel
sudo systemctl restart wings
```

---

## 🧰 Command-Line Tools

```bash
P="sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings /opt/stratus/panel/server.js"

echo 'NEWPASSWORD' | $P --reset-password USERNAME
echo 'PASSWORD'    | $P --create-admin NEWADMIN
$P --add-node "Name" http://10.0.0.5:9090 TOKEN
```

Passwords come from stdin, so they never show in `ps`.

Lost 2FA device? Admin: **Users -> Reset 2FA**.

---

## 🛠️ Operations

```bash
journalctl -u stratus-panel -f
journalctl -u wings -f
sudo bash install.sh --update
sudo bash uninstall.sh
```

💾 **Panel backup:** `systemctl stop stratus-panel`, copy the whole `/var/lib/stratus/` folder (WAL files included), start again.

---

## 🩺 Troubleshooting

| Symptom | Check this first |
| :--- | :--- |
| 🔴 Node *offline* | Is `wings` running? Right port? Same token both sides? Firewall open to panel IP? |
| 🔴 502 unreachable | Same as above. Panel cannot reach Wings. |
| 🎮 Server will not start | Open console. Wings prints `could not start: ...`. Check command + files exist. |
| 🐳 Docker does nothing | Server needs a Docker image. `wings` user must be in `docker` group. |
| 🔒 Cert not issued | DNS wrong/missing, stray `AAAA`, ports 80/443 blocked, or another web server there. Fix DNS, Caddy retries alone. |
| 🔐 Cannot log in behind proxy | `trust_proxy: true` + proxy sends forwarded headers. |
| 💥 Panel will not start | `journalctl -u stratus-panel -n 50` + `node -v` needs 22.5+. |

---

## 🧪 Run It By Hand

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

## 🔌 API in Brief

Panel API under `/api` uses cookie session + `X-CSRF-Token` on every write. Wings API is token-protected and panel-only.

- **Panel:** `/api/login`, `/api/me`, `/api/servers[/:id[/power|command|console|files|upload|download|backups|subusers|schedules]]`, `/api/nodes`, `/api/users`, `/api/activity`, `/api/account/...`
- **Wings:** `/health`, `/servers`, `/servers/:id[/power|command|console|files|upload|download|backups]`

---

## 📊 Status and Limitations

✅ **Tested:** Full panel + Wings API, permissions, 2FA, CSRF, live console, file jail, upload/download, backups. Web UI in headless browser. DNS logic vs simulated answers. ~20,000 req/s on 1 core for session check + page load.

⚠️ **Not tested yet:** Installer on a real server, Docker mode, ARM machines.

> [!WARNING]
> Test on a spare server first. Use staging mode for HTTPS.

**Not included vs Pterodactyl:** Eggs/nests, port allocation, per-server databases, app API keys, fine-grained subuser perms, email, 2FA recovery codes.

> [!CAUTION]
> Wings runs servers as normal processes under the `wings` user. On the same node, servers can read each other files unless you use Docker mode. Only give admin to people you trust. The start command runs on the node.

---

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,26,42&height=140&section=footer&text=STRATUS%20PANEL&fontSize=36&fontColor=ffffff&desc=Lightweight.%20No%20dependencies.%20Just%20Node.&descSize=16" width="100%"/>

<img src="https://img.shields.io/badge/Built_with-Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
<img src="https://img.shields.io/badge/Powered_by-SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white" />
<img src="https://img.shields.io/badge/HTTPS_by-Caddy-1F88C0?style=for-the-badge" />

</div>
