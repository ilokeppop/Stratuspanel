<div align="center">
  <img src="./logo.png" alt="Stratus Panel Logo" width="140" />
  <h1>STRATUS PANEL</h1>
  <p><strong>Zero-bloat game server control panel & daemon built in pure Node.js</strong></p>
  <p>No PHP · No Redis · No Composer · No Build Step</p>
</div>

---

## Overview

Stratus Panel runs as a single Node.js web process backed by SQLite, paired with one Wings daemon per host machine. Docker handles process, CPU, RAM, and PID isolation, while Caddy optionally provides automatic HTTPS.

## Core Capabilities

- **Server Lifecycle & Files:** Start, stop, restart, kill, live console logs, resource graphs, jailed file manager, and up to 10 `tar.gz` backups per server.
- **Templates & Networking:** Reusable Eggs & Nests with JSON import/export, IP:port allocation pools, and dynamic `{{PORT}}` startup variables.
- **Databases & Security:** Per-server MariaDB/MySQL databases, `stk_...` API keys with IP allow-lists, TOTP 2FA with 8 recovery codes, 19 subuser permissions, and encrypted secrets at rest.
- **Automation & Alerts:** Crash auto-recovery, node-to-node server transfers, cron schedules, SMTP password resets/invites, and Discord or Slack webhooks.

## Requirements

- **OS:** Linux with `systemd` (Debian, Ubuntu, Fedora, RHEL, or Arch) and root access.
- **Runtime:** Node.js `22.5+` for the panel (`18+` for Wings), `tar`, and Docker (auto-installed with Wings).
- **Database Client:** `mysql` or `mariadb` CLI on the panel host if using per-server databases.

## Installation

> [!WARNING]
> Keep `install.sh`, `uninstall.sh`, `server.js`, `wings.js`, `app.js`, `index.html`, `style.css`, and `sshd-stratus.conf` together in one directory.

```bash
sudo bash install.sh
```

The installer sets up the panel (`/opt/stratus/panel`), Wings (`/opt/wings`), systemd units (`stratus-panel` and `wings`), optional Caddy HTTPS, and optional MariaDB hosts. Run `sudo bash install.sh --update` to upgrade in place while preserving your database and `secret.key`.

## Configuration & SFTP

- **Panel Settings:** Stored in `/etc/stratus/config.json` (enable `trust_proxy` when running behind a reverse proxy).
- **Daemon Settings:** Stored in `/etc/wings/config.json` (controls node tokens, upload/download caps, backup retention, and optional TLS certificates).
- **SFTP Access:** The root `sshd-stratus.conf` file configures chrooted SFTP access so users can manage server files safely over SSH.
- **State & Backups:** Always back up `/var/lib/stratus/` together with `secret.key` while the panel is stopped, as encrypted tokens and passwords cannot be recovered without that key.

## CLI Management

Run administrative tasks directly via `server.js` using your configuration path:

```bash
CMD="sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings /opt/stratus/panel/server.js"
echo 'NEW_PASS' | $CMD --create-admin admin_user
$CMD --add-node "Node-1" http://10.0.0.5:9090 NODE_TOKEN
```

Additional flags support resetting user passwords, updating the public panel URL, and registering MySQL database hosts.

## Local Development

Both `server.js` and `wings.js` live directly in the repository root. You can launch a local test stack without installing system services:

```bash
REPO_DIR="/path/to/Stratuspanel"
WINGS_CONFIG=./wings.json node "$REPO_DIR/wings.js" &
STRATUS_CONFIG=./panel.json node --no-warnings "$REPO_DIR/server.js"
```

## Security & Notes

- **Container Isolation:** Assign a Docker image to every Egg so CPU, memory, and process limits are strictly enforced and servers cannot read sibling folders.
- **Network Firewalling:** Wings communicates over plain HTTP by default; restrict port `9090` strictly to your panel server's IP address or private VPN mesh.
- **Uninstall:** Run `sudo bash uninstall.sh` from the repository directory to remove services and application files.
