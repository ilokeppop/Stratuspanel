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
