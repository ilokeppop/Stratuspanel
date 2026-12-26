## 2.3.0

**SFTP on every node**
- SFTP runs on the node where a server lives, not only on the panel's machine. The panel asks that node's Wings, which asks its own root helper through sudo. Remote nodes work the same way
- The installer sets SFTP up on any node that runs Wings (it asks, and defaults to yes)

**File ownership fixed**
- Files created over SFTP are handed back to the Wings user automatically. A node job runs every 5 minutes (`reown_interval_ms`) and again when a login is removed, so the game and the panel always own their files
- Wings' sudo rule now belongs to the `wings` user; the panel no longer needs root access

**Upgrade note:** nodes installed before 2.3.0 need SFTP re-enabled with the new installer (`sudo bash install.sh --update` does not install the helper yet; run the installer's SFTP step again).

## 2.2.1

**Limits fixed**
- Every server now runs in a container when Docker is enabled (the installer enables it). Memory, CPU and process limits apply to every server, not only those with an image
- Wings refuses to start a server that has no Docker image, with a message saying why, instead of running it without limits. Set an image on the server (eggs include one) or set `default_image` in the Wings config
- Memory swap is capped to the same value as memory, so a server cannot use swap beyond its limit
- Containers run as the Wings user, so files created by a server stay manageable
- Containers get `no-new-privileges`

**Upgrade note:** servers created without a Docker image will not start until an image is set on them (Settings → Docker image)

## 2.2.0

**SFTP with OpenSSH**
- Each server can have its own SFTP login (FileZilla, WinSCP). The login sees only that server's files, inside a chroot jail
- Create or reset the login from the Files tab; the password is shown once and is never stored by the panel
- A new permission, "SFTP login", controls who may create logins; owners always can
- Turning SFTP off, or deleting a server, removes its login and its mount
- The installer sets up OpenSSH, a sudo rule limited to one helper, and an sshd rule that allows SFTP only (no shell, no forwarding)
- Limitation: SFTP works for servers on the same machine as the panel's Wings

## 2.1.0

**Panel**
- Tags and a join-info field per server, with a search that matches names, owners and tags. Copy join info button
- Player counts for Minecraft (Server List Ping) and Source-engine games such as CS2 and Rust (A2S_INFO), shown on server cards
- Idle auto-stop: a server with nobody online for N minutes is stopped and its owner is notified
- Resource alerts (once every 6 hours per kind): disk at 90% or more of its limit, memory at 95% or more, and a server that fails to start (for example because a port is in use)
- Bulk actions on selected servers: start, restart, stop, back up. Each server is reported separately
- Software tab: install Paper and Fabric as the server jar, and Modrinth plugins or mods, all checked against the publisher's checksum (SHA-256 for Paper, SHA-512 for Modrinth). Fabric's launcher endpoint publishes no checksum, so that download is not verified

**Wings**
- File search by name, across the whole server folder
- Deleted files go to a trash kept for 7 days. Restore, delete for good, or empty the trash
- Downloads can be checked against a SHA-256 or SHA-512 checksum; a mismatch is refused and the file discarded
- The disk quota counts trash too, so deleting files cannot be used to get around a limit

**Installer**
- Checks the machine before installing anything: systemd, CPU, memory, free disk, internet access to the download hosts, and whether the ports are free
- Installs its own requirements (including dig and ss for the DNS and port checks) and verifies each one afterwards
- `--yes` runs unattended with defaults; set STRATUS_ADMIN_PASS first

# Changelog

## 2.0.0

The first complete release of Stratus: a game server panel and its node daemon, Wings.

**Installer**
- Interactive install for the panel, Wings, or both, with a banner, coloured steps, spinners and a log file (`/var/log/stratus-install.log`)
- Installs and enables Docker automatically with Wings, and checks it responds
- Optional free HTTPS with Let's Encrypt through Caddy, with DNS checks and a certificate check at the end
- Optional MariaDB for per-server databases
- `--update` keeps all data, `--help`, `--version`, and a separate `uninstall.sh`

**Panel**
- Servers: start, stop, restart, kill, live console, memory and CPU graphs, resource history (up to 7 days)
- Eggs and nests, port allocations, startup variables, per-server databases
- Files (edit, upload, download), backups, scheduled actions, cloning, moving between nodes
- Crash recovery with automatic restart and email or webhook alerts
- Per-server limits: memory, CPU, disk and process count
- Accounts: scrypt passwords, 2FA with recovery codes, sign-in log, API keys
- Permission groups and per-server sharing with 19 fine-grained permissions
- Notifications with Discord and Slack webhooks
- Themes (system, dark, light), accent colours, English, Spanish and German for the main screens
- Email for password reset, invitations and notices
- Node tokens, database passwords and SMTP password encrypted at rest

**Wings**
- Runs servers as processes or in Docker containers, with console streaming and a jailed file manager
- Backups, archive import with link checks, egg downloads with private-address protection
- Disk and process limit watchdog
