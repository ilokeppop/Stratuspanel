## 2.16.0

**Installer: LXC and a self-test**
- On a node (Wings installed), the installer installs LXC, its bridge (`lxc-net`) and dnsmasq, and enables them at boot
- After Wings is up, it creates a 512 MB Debian 12 test VPS through Wings, starts it, checks the memory limit (in the container config and in the kernel), runs a command inside it, then stops and deletes it. Each step is reported; a failure exits the installer with a message
- `--no-lxc` skips LXC entirely; `--skip-lxc-test` installs LXC but skips the test VPS

## 2.15.0

**VPS (Debian and Ubuntu, LXC containers)**
- New server type: VPS. Pick Debian 12, Debian 13, Ubuntu 22.04 or Ubuntu 24.04. Each VPS is a full system container with its own init and package manager
- Wings creates the container with the LXC tools on first start, applies memory, CPU and process limits, and starts, stops or kills it like any other server
- Deleting a VPS destroys its container
- Terminal tab on each VPS: a real pseudo-terminal (editors and full-screen programs work), resizing, paste, up to 4 terminals per VPS, idle sessions close after 15 minutes
- New permission "Terminal (VPS)"; users without it get "not found" for the VPS
- Keystrokes are not logged. Opening and closing terminals is recorded in the activity log

**Not tested here**
- Real LXC containers and real Debian/Ubuntu images: this build sandbox has no LXC. The container lifecycle was tested with stand-in tools; the terminal was tested with a real pseudo-terminal
- Networking: containers get LXC's default bridge; port forwarding into a VPS is not set up yet

**Fixes**
- Terminal resize sends rows and columns in the right order

## 2.14.0

**`stratus` command line**
- `stratus doctor`: checks the config, database, encryption key, panel, Wings, nodes, Docker, sudo rules, SFTP settings, disk and memory. Each problem comes with the command that fixes it. Exit code 1 when something is broken
- `stratus status`, `stratus logs [panel|wings] [-f]`, `stratus restart panel|wings`, `stratus backup FILE`
- `stratus users list|create|role`, `stratus keys list|create|revoke`: accounts and API keys, from the command line
- `stratus nodes`, `stratus servers`, `stratus api GET|POST|PATCH|DELETE /path [JSON]`: through the API with a key
- `stratus config show|set-url|set-key`: stores the panel address and key in `/etc/stratus/cli.json` (private)
- Installed by the installer when `cli/stratus.js` is in the download (optional in the flat layout)

**Sign in with Google and Discord (optional)**
- Settings → sign-in providers: add a client ID and secret for Google or Discord. Each stays off until both are set
- Accounts are linked by the provider's stable ID. An existing account is matched by email only when the provider says the email is verified
- New people get an account only when sign-up is on. Accounts made this way have no password (they sign in with the provider)
- The sign-in page shows "Continue with Google" / "Continue with Discord" when they are on

**Fix**
- A revoked API key stops working at once (it was cached for up to 30 seconds)

## 2.13.0

**Look and feel**
- Watermark on every page and on the public status page: ©2026 Kova LLC / Nibir Baruah
- Ripple on every button and nav link
- Cards get a soft spotlight that follows the cursor
- Starting a server throws confetti
- The Stratus logo bounces when clicked; five clicks say hello
- Everything playful switches off for reduced-motion users

**Not in this release**
- Off-node backup copies: signing is written and checked against AWS's published example, but the feature itself is not connected yet (`panel/lib/sigv4.js` is unused for now)
## 2.12.0

**Create an account from the website**
- Admins turn it on in Settings → Accounts. Off by default
- Sign-in page shows "Create one" when it is on; the form asks for username, optional email and password
- New accounts are normal users with no servers. Rate-limited per address (5 an hour)

**Passkeys (WebAuthn)**
- Account page: add a passkey (fingerprint, face, device PIN or security key), name it, remove it
- Sign-in page: "Sign in with a passkey" (no password needed)
- Checks: challenge, origin, site identity, user presence, signature, and a counter that must move forward (a copied key is refused)
- Needs the panel URL set in Settings, and HTTPS for remote access. Supports ES256 (P-256) passkeys with "none" attestation (what built-in and most standard authenticators use)

**Fixes**
- Account page: the passkey section no longer replaces the recovery-code section
- Settings → Accounts saves what is shown on screen

## 2.11.0

**Templates and expiry in the panel**
- Server → Settings: *Save as template* (stop the server first) and an *Expiry* card: set a date, remove it, or renew for N days
- Servers page: a *Templates* card lists templates, creates a server from one (choose name, owner and node), and deletes templates
- Fix: the template list rendered its rows as text on some browsers; it now renders properly

## 2.10.0

**Panel motion**
- Loading: skeleton placeholders while a server page loads; a spinner on any power button while its request runs
- Standby: offline servers breathe slowly in the list and on the server page
- Power actions: Start flashes green, Stop fades the status, Restart turns its button, Kill shakes the card with a red pulse. Status changes pulse once
- Console lines fade in as they arrive
- Empty server list shows a gently floating icon; toasts show a shrinking timer bar
- All of it turns off when the device asks for reduced motion

## 2.9.0 (batch C, part 2)

**Expiry and renewal**
- Servers can get an expiry date. Reminders go to the owner (notification and email) 7, 3 and 1 day(s) before
- At expiry a running server is stopped and cannot be started until renewed. Renewing adds days to the current expiry (or from today if it has passed)
- API: `POST /api/servers/:id/expiry` (set or clear), `POST /api/servers/:id/renew` (days)

**Server templates**
- Save a stopped server as a template (settings and files). Create new servers from a template onto any node, with the files copied over
- A server that a template uses cannot be deleted until the template is deleted
- API: `GET/POST /api/templates`, `DELETE /api/templates/:id`, `POST /api/templates/:id/create`

**Install from a flat folder**
- The installer accepts all Stratus files side by side in one folder (no `panel/` or `wings/` subfolders). It checks the files first and stages them into the layout it installs from

**Not yet**
- Buttons for expiry and templates in the panel interface (the API works now)
## 2.8.0 (batch C, part 1)

**Node maintenance mode**
- Nodes → Maintenance: a node in maintenance takes no new servers and cannot be a move target
- Nodes → Drain: moves every server off the node to another healthy node. Running servers are stopped first. Results are reported per server

**Panel backup and restore**
- `node server.js --export-backup FILE.tar.gz`: database, encryption key and config in one file
- `node server.js --import-backup FILE.tar.gz [--force]`: restores into the data folder (the old database is kept as `stratus.db.before-restore`). Refuses non-backups and refuses to overwrite without `--force`

**Internal**
- Moving a server is one shared function now (used by the transfer route and drain)
## 2.7.0 (batch B)

**Whitelist and ban editor**
- Players tab per server: add or remove whitelisted players and bans, with names resolved to real UUIDs through Mojang
- Offline servers: the `whitelist.json` and `banned-players.json` files are edited, in Minecraft's format
- Running servers: the change is sent to the server as `whitelist add/remove` or `ban/pardon` commands, so the server writes its own files

**Plans and quotas per group**
- Each group can set a plan per member: maximum servers, total memory and total disk (0 = unlimited)
- A member's limit is the most generous of their groups; a group without a plan makes it unlimited
- Checked when creating a server and when changing a server's owner, memory or disk. Admins own their servers outside the plan only if they are not in a plan group

**Usage reports**
- Users → Usage: CPU hours, memory GB-hours and average disk per user and per group, for the last 30 days, with CSV export
- Disk is sampled every minute for every server; CPU and memory while they run
- Bandwidth is not measured

**Plugin and mod update check**
- Installs from Modrinth are tracked (project, version, checksum)
- Software tab: shows the latest version of each installed plugin or mod, and updates it in one click (the server must be stopped; the old file goes to the trash; the checksum is verified)

**Fixes**
- Installs no longer fail with an internal error when a catalog entry lacks metadata
## 2.6.0 (batch A)

**Port range planner**
- Node → Ports shows free and used ports, free ranges, and conflicts (the same port on 0.0.0.0 and a specific IP)
- Live check: which allocated ports are already taken on the machine
- Adding ports reports conflicts instead of silently skipping them

**Console history**
- Every server's console is saved to disk (`console.log`), rotated at 5 MB with one previous file kept
- Search past output (case-insensitive) and download the whole history as text, from the Console tab

**Prometheus metrics**
- `GET /metrics` (disabled unless `metrics_token` is set in the panel config; requires `Authorization: Bearer <token>`)
- Node health, memory, load and server count; server up, memory, memory limit, CPU and player count

**Fixes**
- Allocation removal now works and is logged (it returned an error in 2.5.0)

## 2.5.0

**Public status page**
- `/status` shows every server you switch on: online, offline or unknown, player count and, if you allow it, join info. No login. Names are escaped, and the page sends its own strict content-security policy
- `/api/public/status` gives the same data as JSON
- Switched on and off per server (admins), with a separate switch for join info
- Results are cached for 10 seconds

**Scheduled backups with retention**
- Backup schedules can keep only the newest N scheduled backups (`keep`). Manual backups are never removed by retention

**Audit log export**
- Admins download every recorded action as CSV from the Activity page or `/api/audit.csv`
- Actions added: removing a port allocation
- Cells that start with `=`, `+`, `-` or `@` are neutralised against spreadsheet formulas

## 2.4.0

**Discord bot (built in)**
- Slash commands for everyone: `/servers`, `/status`, `/start`, `/stop`, `/restart`, `/players`, `/join`, `/link`, `/unlink`, `/help`
- Admin commands: `/kill`, `/backup`, `/command`, `/nodes`
- Users link their panel account once with a 6-digit code from the Account page; commands then follow that account's permissions, sharing and groups
- A live status message in a channel (servers, players, memory, node health), updated every minute
- No extra packages: commands arrive as signed HTTP requests (Ed25519 checked with Node's crypto) and the bot uses Discord's REST API
- Settings → Discord bot: application ID, public key, token (stored encrypted), server ID, status channel; register commands with one button

**Upgrade note:** set the Interactions Endpoint URL in the Discord Developer Portal to `https://your-panel/api/discord/interactions`. The panel must be reachable over HTTPS from the internet for this.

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
