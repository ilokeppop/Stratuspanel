#!/usr/bin/env bash
# Removes Stratus Panel and/or Wings. Run as root: sudo bash uninstall.sh
set -euo pipefail
C_CYN=$(printf "\033[36m"); C_DIM=$(printf "\033[2m"); C_RST=$(printf "\033[0m")
if [ ! -t 1 ] || [ -n "${NO_COLOR:-}" ]; then C_CYN=""; C_DIM=""; C_RST=""; fi
printf "\n%s" "$C_CYN"; cat <<'ART'
   ☁  ☁   Stratus uninstaller
  ☁ ☁ ☁   Removes the panel and/or Wings. Your data is kept unless you say so.
ART
printf "%s\n" "$C_RST"
[ "$(id -u)" -eq 0 ] || { echo "Run as root." >&2; exit 1; }
yn() { local a; read -r -p "$1 [$2]: " a || true; a="${a:-$2}"; [[ "$a" =~ ^[Yy] ]]; }

if [ -f /etc/systemd/system/stratus-panel.service ] && yn "Remove the panel?" "y"; then
  DIR="$(sed -n 's|^ExecStart=.* \(.*\)/panel/server.js|\1|p' /etc/systemd/system/stratus-panel.service)"
  DATA="$(sed -n 's|^ReadWritePaths=||p' /etc/systemd/system/stratus-panel.service)"
  systemctl disable --now stratus-panel.service || true; rm -f /etc/systemd/system/stratus-panel.service
  [ -n "$DIR" ] && rm -rf "$DIR/panel" && rmdir "$DIR" 2>/dev/null || true
  rm -rf /etc/stratus
  if yn "Also delete the panel database (users, servers, nodes, activity)?" "n"; then rm -rf "${DATA:-/var/lib/stratus}"; fi
  userdel stratus 2>/dev/null || true
  echo "Note: MariaDB (if the installer set it up) was left installed with its data. Remove it yourself if you no longer need it."
  if [ -f /etc/caddy/stratus.caddy ]; then
    rm -f /etc/caddy/stratus.caddy; sed -i '\|^import /etc/caddy/stratus.caddy$|d' /etc/caddy/Caddyfile 2>/dev/null || true
    systemctl reload caddy 2>/dev/null || true; echo "Removed the panel's HTTPS site from Caddy (Caddy itself was left installed)."
  fi
fi
if [ -x /usr/local/sbin/stratus-sftp-helper ] && yn "Remove SFTP logins (OpenSSH users sf*) and the SFTP settings?" "y"; then
  for id in $(getent passwd | awk -F: '/^sf[a-z0-9]+:/ {print substr($1,3)}'); do /usr/local/sbin/stratus-sftp-helper disable "$id" >/dev/null 2>&1 || true; done
  rm -f /usr/local/sbin/stratus-sftp-helper /etc/sudoers.d/stratus /etc/ssh/sshd_config.d/99-stratus-sftp.conf /etc/stratus/sftp.conf
  systemctl reload ssh >/dev/null 2>&1 || systemctl reload sshd >/dev/null 2>&1 || true
  echo "SFTP removed. (The OpenSSH server itself was left installed.)"
fi
if [ -f /etc/systemd/system/wings.service ] && yn "Remove Wings?" "y"; then
  DIR="$(sed -n 's|^ExecStart=.* \(.*\)/wings.js|\1|p' /etc/systemd/system/wings.service)"
  DATA="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync("/etc/wings/config.json")).data_dir)}catch{}' 2>/dev/null || true)"
  systemctl disable --now wings.service || true; rm -f /etc/systemd/system/wings.service
  [ -n "$DIR" ] && rm -rf "$DIR"; rm -rf /etc/wings
  if yn "Also delete ALL game server files and backups on this node?" "n"; then rm -rf "${DATA:-/var/lib/wings}"; fi
  userdel wings 2>/dev/null || true
fi
systemctl daemon-reload; echo "Done."
