#!/usr/bin/env bash
# Stratus Panel installer - asks a few questions, then installs everything.
#   sudo bash install.sh            fresh install (panel, Wings, or both)
#   sudo bash install.sh --update   copy new code from this folder and restart services (keeps all data)
# Needs systemd. Supports Debian/Ubuntu (apt), Fedora/RHEL (dnf/yum) and Arch (pacman).
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_MAJOR=22

STRATUS_VERSION="2.16.0"
LOG="${STRATUS_LOG:-/var/log/stratus-install.log}"
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RST=$'\033[0m'; C_BOLD=$'\033[1m'; C_DIM=$'\033[2m'; C_RED=$'\033[31m'; C_GRN=$'\033[32m'
  C_YEL=$'\033[33m'; C_BLU=$'\033[34m'; C_CYN=$'\033[36m'; C_VIO=$'\033[35m'
else
  C_RST=""; C_BOLD=""; C_DIM=""; C_RED=""; C_GRN=""; C_YEL=""; C_BLU=""; C_CYN=""; C_VIO=""
fi
SYM_OK="✔"; SYM_ERR="✖"; SYM_INFO="➜"; SYM_WARN="!"
case "${LANG:-}${LC_ALL:-}" in *UTF-8*|*utf8*) ;; *) SYM_OK="+"; SYM_ERR="x"; SYM_INFO=">";; esac
c_ok()   { printf '  %s%s%s %s\n' "$C_GRN" "$SYM_OK" "$C_RST" "$*"; }
c_info() { printf '  %s%s%s %s\n' "$C_CYN" "$SYM_INFO" "$C_RST" "$*"; }
c_err()  { printf '  %s%s%s %s\n' "$C_RED" "$SYM_ERR" "$C_RST" "$*" >&2; }
die()    { c_err "$*"; echo "    ${C_DIM}log: $LOG${C_RST}" >&2; exit 1; }
banner() {
  printf '%s' "$C_CYN"
  cat <<'ART'
            .--.
         .-(    ).
        (___.__)__)            _____ _____ ____      _  _____ _   _ ____
                              / ____|_   _|  _ \    / \|_   _| | | / ___|
                              \___ \ | | | |_) |  / _ \ | | | | | \___ \
                               ___) || | |  _ <  / ___ \| | | |_| |___) |
                              |____/ |_| |_| \_\/_/   \_\_|  \___/|____/
ART
  printf '%s' "$C_RST"
  printf '  %sGame server panel + node daemon%s   %sv%s%s\n' "$C_BOLD" "$C_RST" "$C_DIM" "$STRATUS_VERSION" "$C_RST"
  printf '  %s─────────────────────────────────────────────────────────────%s\n\n' "$C_DIM" "$C_RST"
}
section() {
  local icon="▌" line="────────────────────────────────────────────────────────────"
  case "$1" in
    *Check*|*check*) icon="🔍";; *Depend*|*Install*|*install*) icon="📦";; *Docker*) icon="🐳";; *Node*) icon="⬢";;
    *Panel*|*panel*) icon="🛰 ";; *Wings*|*wings*) icon="🌬 ";; *Summary*) icon="📋";; *) icon="✦ ";;
  esac
  [ "$SYM_OK" = "+" ] && icon=">"
  printf '\n  %s%s  %s%s\n' "$C_VIO$C_BOLD" "$icon" "$1" "$C_RST"
  printf '  %s%s%s\n' "$C_DIM" "${line:0:$(( ${#1} + 4 ))}" "$C_RST"
}
progress_bar() {   # progress_bar CURRENT TOTAL LABEL
  local cur=$1 tot=$2 label="$3" w=30 filled i bar=""
  filled=$(( cur * w / tot )); for ((i=0;i<w;i++)); do if [ "$i" -lt "$filled" ]; then bar+="█"; else bar+="░"; fi; done
  [ "$SYM_OK" = "+" ] && bar="${bar//█/#}" && bar="${bar//░/.}"
  printf '  %s[%s]%s %3d%%  %s\n' "$C_CYN" "$bar" "$C_RST" $(( cur * 100 / tot )) "$label"
}
box_line() { printf '  %s│%s %-56s %s│%s\n' "$C_DIM" "$C_RST" "$1" "$C_DIM" "$C_RST"; }
summary_box() {   # summary_box "Title" line1 line2 ...
  local title="$1"; shift
  printf '\n  %s╭────────────────────────────────────────────────────────────╮%s\n' "$C_CYN" "$C_RST"
  printf '  %s│%s  %s%-58s%s%s│%s\n' "$C_CYN" "$C_RST" "$C_BOLD" "$title" "$C_RST" "$C_CYN" "$C_RST"
  printf '  %s├────────────────────────────────────────────────────────────┤%s\n' "$C_CYN" "$C_RST"
  local l; for l in "$@"; do printf '  %s│%s  %-58s%s│%s\n' "$C_CYN" "$C_RST" "$l" "$C_CYN" "$C_RST"; done
  printf '  %s╰────────────────────────────────────────────────────────────╯%s\n' "$C_CYN" "$C_RST"
}
# step "message" command args...  -> spinner while it runs, output goes to the log
step() {
  local msg="$1"; shift; local rc i=0 frames='⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'; [ "$SYM_OK" = "+" ] && frames='|/-\'
  mkdir -p "$(dirname "$LOG")" 2>/dev/null || LOG=/tmp/stratus-install.log
  printf '\n### %s  %s\n' "$(date '+%F %T')" "$msg" >>"$LOG"; local from; from=$(( $(wc -l <"$LOG") ))
  if [ -t 1 ]; then
    ( "$@" >>"$LOG" 2>&1 ) & local pid=$!
    while kill -0 "$pid" 2>/dev/null; do
      printf '\r  %s%s%s %s' "$C_CYN" "${frames:i++%${#frames}:1}" "$C_RST" "$msg"; sleep 0.12
    done
    wait "$pid"; rc=$?
  else
    echo "  ... $msg"; "$@" >>"$LOG" 2>&1; rc=$?
  fi
  if [ "$rc" -eq 0 ]; then printf '\r  %s%s%s %s\033[K\n' "$C_GRN" "$SYM_OK" "$C_RST" "$msg"
  else printf '\r  %s%s%s %s\033[K\n' "$C_RED" "$SYM_ERR" "$C_RST" "$msg"; echo "    ${C_DIM}last lines of $LOG:${C_RST}" >&2; tail -n +$((from + 1)) "$LOG" | tail -n 8 | sed 's/^/    | /' >&2; exit 1; fi
}
ask() { local __v="$1" __q="$2" __d="${3-}" __a; if [ "${YES:-0}" = 1 ]; then printf -v "$__v" '%s' "$__d"; return; fi; if [ -n "$__d" ]; then read -r -p "$__q [$__d]: " __a || true; __a="${__a:-$__d}"; else read -r -p "$__q: " __a || true; fi; printf -v "$__v" '%s' "$__a"; }
ask_yn() { local __a; if [ "${YES:-0}" = 1 ]; then [[ "$2" =~ ^[Yy] ]]; return; fi; read -r -p "$1 [$2]: " __a || true; __a="${__a:-$2}"; [[ "$__a" =~ ^[Yy] ]]; }
ask_secret() {
  local __v="$1" __q="$2" __a __b
  if [ "${YES:-0}" = 1 ]; then local __p="${STRATUS_ADMIN_PASS-}"; [ "${#__p}" -ge 8 ] || die "Unattended install needs STRATUS_ADMIN_PASS set to a password of 8+ characters."; printf -v "$__v" '%s' "$__p"; return; fi
  while true; do
    read -r -s -p "$__q: " __a || die "No input received (is stdin closed?). Run the installer in a terminal."; echo
    [ "${#__a}" -ge 8 ] || { c_err "At least 8 characters, please."; continue; }
    read -r -s -p "Repeat it: " __b || die "No input received."; echo
    [ "$__a" = "$__b" ] && break || c_err "Does not match, try again."
  done
  printf -v "$__v" '%s' "$__a"
}
check_port() { [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -ge 1 ] && [ "$2" -le 65535 ] || die "$1 must be a port number (1-65535)."; }
check_name() { [[ "$2" =~ ^[A-Za-z0-9_.-]{3,32}$ ]] || die "$1 must be 3-32 characters: letters, digits, _ . -"; }
check_path() { [[ "$2" =~ ^/[A-Za-z0-9_./-]*$ ]] || die "$1 must be an absolute path using only letters, digits and _ . / -"; }
rand_hex() { openssl rand -hex "${1:-24}"; }

# Flat layout: all files can sit next to install.sh with no folders. They are staged into the layout the
# installer expects (panel/, panel/public/, wings/, sftp/) in a temporary folder, which is removed on exit.
install_cli() {   # the `stratus` command: optional, skipped when cli/stratus.js is not in the download
  [ -f "$SRC/cli/stratus.js" ] || return 0
  install -d -m 755 "$PANEL_DIR/cli"; install -m 755 "$SRC/cli/stratus.js" "$PANEL_DIR/cli/stratus.js"
  echo "$STRATUS_VERSION" > "$PANEL_DIR/VERSION"
  cat > /usr/local/bin/stratus <<WRAP
#!/bin/sh
# Stratus command line. Most commands need root for the config file: sudo stratus doctor
export STRATUS_HOME="$PANEL_DIR" STRATUS_CONFIG=/etc/stratus/config.json
exec "$(command -v node || echo /usr/local/bin/node)" "$PANEL_DIR/cli/stratus.js" "\$@"
WRAP
  chmod 755 /usr/local/bin/stratus
}
stage_flat() {
  if [ -d "$SRC/panel" ] && [ -d "$SRC/wings" ]; then return 0; fi          # already in folder layout
  local f missing=""
  for f in server.js index.html app.js style.css wings.js stratus-sftp-helper sshd-stratus.conf; do
    [ -f "$SRC/$f" ] || missing="$missing $f"
  done
  [ -z "$missing" ] || die "Missing files next to install.sh:$missing"
  STAGE="$(mktemp -d /tmp/stratus-stage.XXXXXX)"; trap 'rm -rf "$STAGE"' EXIT
  mkdir -p "$STAGE/panel/public" "$STAGE/wings" "$STAGE/sftp"
  cp "$SRC/server.js" "$STAGE/panel/"
  cp "$SRC/index.html" "$SRC/app.js" "$SRC/style.css" "$STAGE/panel/public/"
  cp "$SRC/wings.js" "$STAGE/wings/"
  cp "$SRC/stratus-sftp-helper" "$SRC/sshd-stratus.conf" "$STAGE/sftp/"
  if [ -f "$SRC/stratus.js" ]; then mkdir -p "$STAGE/cli"; cp "$SRC/stratus.js" "$STAGE/cli/"; fi
  SRC="$STAGE"
}
usage() {
  cat <<USAGE
Stratus $STRATUS_VERSION installer

  sudo bash install.sh              interactive install (panel, Wings, or both)
  sudo bash install.sh --update     replace the code with this folder's copy, keep all data
  sudo bash install.sh --yes        unattended install with defaults (set STRATUS_ADMIN_PASS first)
  --no-lxc                          do not install LXC (no VPS support on this node)
  --skip-lxc-test                   install LXC but skip the automatic test container
  bash install.sh --version         print the version
  bash install.sh --help            show this help

Log file: $LOG
Set NO_COLOR=1 to turn off colours.
USAGE
}
case "${1-}" in
  -h|--help) usage; exit 0 ;;
  -y|--yes|--update) ;;
  -V|--version) echo "Stratus $STRATUS_VERSION"; exit 0 ;;
esac
stage_flat
[ "$(id -u)" -eq 0 ] || die "Run this installer as root: sudo bash install.sh"
command -v systemctl >/dev/null || die "systemd is required."
[ -d "$SRC/panel" ] && [ -d "$SRC/wings" ] || die "Run this from the folder that holds the Stratus files."

pkg_install() {   # pkg_install <apt names> | <dnf names> | <pacman names>
  local apt="$1" rpm="$2" arch="$3"
  if command -v apt-get >/dev/null; then export DEBIAN_FRONTEND=noninteractive; apt-get update -y >/dev/null; apt-get install -y $apt
  elif command -v dnf >/dev/null; then dnf install -y $rpm
  elif command -v yum >/dev/null; then yum install -y $rpm
  elif command -v pacman >/dev/null; then pacman -Sy --noconfirm --needed $arch
  else die "Unsupported package manager. Install manually: $apt"; fi
}

install_mariadb() {   # install_mariadb server|client
  if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive; apt-get update -y >/dev/null
    if [ "$1" = server ]; then apt-get install -y mariadb-server mariadb-client; else apt-get install -y mariadb-client; fi
  elif command -v dnf >/dev/null || command -v yum >/dev/null; then
    local pm; pm="$(command -v dnf || command -v yum)"; if [ "$1" = server ]; then $pm install -y mariadb-server mariadb; else $pm install -y mariadb; fi
  elif command -v pacman >/dev/null && [ "$1" = client ]; then pacman -Sy --noconfirm --needed mariadb-clients
  else die "Cannot install MariaDB automatically on this system. Install a MySQL/MariaDB client yourself and add your database host in the panel's Settings."; fi
}
install_docker() {   # installs Docker Engine if missing, enables it at boot, starts it and checks that it answers
  if ! command -v docker >/dev/null; then
    c_info "Installing Docker Engine (official get.docker.com script)..."
    curl -fsSL https://get.docker.com -o /tmp/get-docker.sh || die "Could not download the Docker installer. Check the internet connection."
    sh /tmp/get-docker.sh || die "Docker installation failed. Install Docker manually and run the installer again."
    rm -f /tmp/get-docker.sh
  else
    c_info "Docker is already installed: $(docker --version 2>/dev/null || echo unknown version)"
  fi
  systemctl enable --now docker >/dev/null 2>&1 || systemctl enable --now docker.service || die "Could not enable and start the Docker service."
  local i
  for i in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
  docker info >/dev/null 2>&1 || die "Docker is installed but the daemon does not respond. See: journalctl -u docker -n 50"
  c_ok "Docker is running and enabled at boot ($(docker --version))."
}
preflight() {
  section "Checking this machine"
  local fails=0 warns=0 mem disk arch
  row() { printf '  %s%s%s %-30s %s\n' "$1" "$2" "$C_RST" "$3" "$4"; }
  ok_row()   { row "$C_GRN" "$SYM_OK" "$1" "$2"; }
  warn_row() { warns=$((warns+1)); row "$C_YEL" "$SYM_WARN" "$1" "$2"; }
  fail_row() { fails=$((fails+1)); row "$C_RED" "$SYM_ERR" "$1" "$2"; }
  if command -v systemctl >/dev/null; then ok_row "systemd" "running"; else fail_row "systemd" "required, not found"; fi
  arch="$(uname -m)"; case "$arch" in x86_64|aarch64|arm64) ok_row "CPU" "$arch";; *) warn_row "CPU" "$arch (not tested)";; esac
  mem="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)"; mem="${mem:-0}"
  if [ "$mem" -ge 1800 ]; then ok_row "Memory" "${mem} MB"; elif [ "$mem" -ge 900 ]; then warn_row "Memory" "${mem} MB (2 GB recommended)"; else fail_row "Memory" "${mem} MB (at least 1 GB needed)"; fi
  disk="$(df -Pm / 2>/dev/null | awk 'NR==2 {print $4}')"; disk="${disk:-0}"
  if [ "$disk" -ge 5120 ]; then ok_row "Free disk on /" "${disk} MB"; elif [ "$disk" -ge 2048 ]; then warn_row "Free disk on /" "${disk} MB (5 GB recommended)"; else fail_row "Free disk on /" "${disk} MB (at least 2 GB needed)"; fi
  if curl -fsS -o /dev/null --max-time 8 https://nodejs.org/dist/ 2>/dev/null; then ok_row "Internet (Node.js)" "reachable"; else fail_row "Internet (Node.js)" "cannot reach nodejs.org"; fi
  if [ "$DO_WINGS" = 1 ] && ! command -v docker >/dev/null; then
    if curl -fsS -o /dev/null --max-time 8 https://get.docker.com 2>/dev/null; then ok_row "Internet (Docker)" "reachable"; else fail_row "Internet (Docker)" "cannot reach get.docker.com"; fi
  fi
  port_busy() { (exec 3<>/dev/tcp/127.0.0.1/"$1") 2>/dev/null; }
  if [ "$DO_PANEL" = 1 ]; then
    if port_busy "$PANEL_PORT" 2>/dev/null && [ -z "$DOMAIN" ]; then warn_row "Panel port $PANEL_PORT" "already in use"; else ok_row "Panel port ${PANEL_PORT:-8080}" "free"; fi
    [ -f /etc/systemd/system/stratus-panel.service ] && warn_row "Existing panel" "found; use --update to keep data"
  fi
  if [ "$DO_WINGS" = 1 ]; then
    if port_busy "$WINGS_PORT" 2>/dev/null; then warn_row "Wings port $WINGS_PORT" "already in use"; else ok_row "Wings port $WINGS_PORT" "free"; fi
    [ -f /etc/systemd/system/wings.service ] && warn_row "Existing Wings" "found; use --update to keep data"
  fi
  if [ "$fails" -gt 0 ]; then die "$fails check(s) failed. Fix them and run the installer again."; fi
  [ "$warns" -gt 0 ] && c_info "$warns warning(s) above. The install continues."
  return 0
}
# verify_requirements: every tool Stratus needs, after the automatic installs
verify_requirements() {
  section "Checking installed requirements"
  local miss=0 t
  for t in curl tar openssl node; do
    if command -v "$t" >/dev/null; then ok_row_v "$t" "$("$t" --version 2>/dev/null | head -n1 | cut -c1-40)"; else printf '  %s%s%s %s missing\n' "$C_RED" "$SYM_ERR" "$C_RST" "$t"; miss=1; fi
  done
  if [ "$DO_WINGS" = 1 ]; then
    if command -v docker >/dev/null && docker info >/dev/null 2>&1; then ok_row_v docker "$(docker --version | cut -c1-50)"; else printf '  %s%s%s docker is missing or not answering\n' "$C_RED" "$SYM_ERR" "$C_RST"; miss=1; fi
  fi
  for t in dig ss; do command -v "$t" >/dev/null && ok_row_v "$t" "present (optional)" || c_info "$t not installed (optional; some checks are skipped)"; done
  [ "$miss" = 0 ] || die "Some requirements are missing (see above)."
}
ok_row_v() { printf '  %s%s%s %-10s %s\n' "$C_GRN" "$SYM_OK" "$C_RST" "$1" "$2"; }

install_lxc() {   # LXC system containers for VPS servers, started at boot
  pkg_install "lxc dnsmasq-base bridge-utils" "lxc dnsmasq bridge-utils" "lxc dnsmasq bridge-utils"
  command -v lxc-create >/dev/null 2>&1 || die "LXC did not install (lxc-create is missing)"
  systemctl enable --now lxc-net >/dev/null 2>&1 || systemctl enable --now lxc-net.service >/dev/null 2>&1 || c_warn "lxc-net (the container bridge) did not start: journalctl -u lxc-net"
  systemctl enable lxc >/dev/null 2>&1 || true
  [ -f /sys/fs/cgroup/cgroup.controllers ] || c_warn "This host uses cgroup v1: memory and CPU limits for VPSes may not apply"
}
lxc_selftest() {   # creates a 512 MB Debian container through Wings, checks it, then removes it
  local ID API H ARCH CF MAXF OUT ST bad=0
  ID="selftest$(rand_hex 2)"; API="http://127.0.0.1:$WINGS_PORT"; H="Authorization: Bearer $NODE_TOKEN"
  ARCH="$(dpkg --print-architecture 2>/dev/null || uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')"
  CF="/var/lib/lxc/stratus-$ID/config"; MAXF="/sys/fs/cgroup/lxc.payload.stratus-$ID/memory.max"
  c_info "Self-test: a 512 MB Debian VPS named $ID, then removed"
  curl -fsS -H "$H" -H 'Content-Type: application/json' -d "{\"kind\":\"lxc\",\"cmd\":\"vps\",\"memory\":512,\"lxc\":{\"distro\":\"debian\",\"release\":\"bookworm\",\"arch\":\"$ARCH\"}}" "$API/servers/$ID" >/dev/null 2>&1 \
    && c_ok "test VPS created on Wings" || { c_err "could not create the test VPS"; return 1; }
  c_info "starting it (the first start downloads the Debian image, this can take a few minutes)"
  curl -fsS -m 1800 -H "$H" -H 'Content-Type: application/json' -d '{"action":"start"}' "$API/servers/$ID/power" >/dev/null 2>&1 \
    && c_ok "start request accepted" || { c_err "start request failed"; bad=1; }
  ST="$(curl -fsS -H "$H" "$API/servers/$ID" 2>/dev/null | sed -n 's/.*"status":"\([a-z]*\)".*/\1/p')"
  [ "$ST" = running ] && c_ok "container is running" || { c_err "container is not running (status: ${ST:-unknown}): journalctl -u wings -n 50"; bad=1; }
  if [ -f "$CF" ] && grep -q '^lxc.cgroup2.memory.max = 536870912$' "$CF"; then c_ok "512 MB memory limit is in the container config"; else c_err "memory limit missing from $CF"; bad=1; fi
  if [ -f "$MAXF" ] && [ "$(cat "$MAXF")" = 536870912 ]; then c_ok "the kernel enforces the 512 MB limit"; else c_warn "could not confirm the kernel memory limit ($MAXF)"; fi
  OUT="$(timeout 180 lxc-attach -n "stratus-$ID" -- sh -c 'echo STRATUS_SELFTEST_OK; head -1 /etc/os-release' 2>&1)"
  if echo "$OUT" | grep -q STRATUS_SELFTEST_OK; then c_ok "ran a command inside the VPS: $(echo "$OUT" | tail -1)"; else c_err "could not run a command inside the VPS: $(echo "$OUT" | tail -1)"; bad=1; fi
  curl -fsS -m 120 -H "$H" -H 'Content-Type: application/json' -d '{"action":"stop"}' "$API/servers/$ID/power" >/dev/null 2>&1 || true
  if curl -fsS -m 300 -X DELETE -H "$H" "$API/servers/$ID?purge=1" >/dev/null 2>&1 && [ ! -d "/var/lib/lxc/stratus-$ID" ]; then c_ok "test VPS removed again"; else c_err "could not remove the test VPS: lxc-destroy -n stratus-$ID -f"; bad=1; fi
  return $bad
}

install_sftp() {   # OpenSSH-based SFTP for servers on this machine (needs the panel and Wings here)
  if command -v apt-get >/dev/null; then export DEBIAN_FRONTEND=noninteractive; apt-get install -y openssh-server sudo
  elif command -v dnf >/dev/null || command -v yum >/dev/null; then $(command -v dnf || command -v yum) install -y openssh-server sudo
  elif command -v pacman >/dev/null; then pacman -Sy --noconfirm --needed openssh sudo
  else die "Install OpenSSH server and sudo yourself, then run the installer again."; fi
  getent group stratus-sftp >/dev/null || groupadd --system stratus-sftp
  install -d -m 755 -o root -g root /srv/stratus /srv/stratus/jail
  install -m 755 -o root -g root "$SRC/sftp/stratus-sftp-helper" /usr/local/sbin/stratus-sftp-helper
  install -d -m 755 /etc/stratus
  printf 'DATA_ROOT=%s\nJAIL=/srv/stratus/jail\nFSTAB=/etc/fstab\nWINGS_USER=wings\nWINGS_GROUP=wings\nSFTP_GROUP=stratus-sftp\n' "$WINGS_DATA/servers" > /etc/stratus/sftp.conf
  chmod 644 /etc/stratus/sftp.conf
  local tmp; tmp="$(mktemp)"; printf 'wings ALL=(root) NOPASSWD: /usr/local/sbin/stratus-sftp-helper enable *, /usr/local/sbin/stratus-sftp-helper setpass *, /usr/local/sbin/stratus-sftp-helper disable *, /usr/local/sbin/stratus-sftp-helper reown *\n' > "$tmp"
  visudo -cf "$tmp" >/dev/null || die "generated sudo rule is invalid (not installed)"
  install -m 440 -o root -g root "$tmp" /etc/sudoers.d/stratus; rm -f "$tmp"
  install -d -m 755 /etc/ssh/sshd_config.d
  install -m 644 -o root -g root "$SRC/sftp/sshd-stratus.conf" /etc/ssh/sshd_config.d/99-stratus-sftp.conf
  if ! grep -qE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/' /etc/ssh/sshd_config 2>/dev/null; then
    { echo 'Include /etc/ssh/sshd_config.d/*.conf'; cat /etc/ssh/sshd_config; } > /etc/ssh/sshd_config.new && mv /etc/ssh/sshd_config.new /etc/ssh/sshd_config
  fi
  if ! sshd -t 2>/dev/null; then rm -f /etc/ssh/sshd_config.d/99-stratus-sftp.conf; die "sshd rejected the SFTP settings; the drop-in was removed. Check: sshd -t"; fi
  systemctl enable --now ssh >/dev/null 2>&1 || systemctl enable --now sshd >/dev/null 2>&1 || die "could not start the SSH server"
  systemctl reload ssh >/dev/null 2>&1 || systemctl reload sshd >/dev/null 2>&1 || true
}

node_ok() { command -v node >/dev/null && node -e 'const[a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=5)?0:1)'; }
install_node() {
  node_ok && return 0
  c_info "Installing Node.js $NODE_MAJOR (official tarball, checksum verified)..."
  local arch; case "$(uname -m)" in x86_64) arch=x64;; aarch64|arm64) arch=arm64;; armv7l) arch=armv7l;; *) die "Unsupported CPU: $(uname -m)";; esac
  local base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x" tmp; tmp="$(mktemp -d)"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  local file; file="$(grep -oE "node-v[0-9.]+-linux-$arch\.tar\.xz" "$tmp/SHASUMS256.txt" | head -n1)"; [ -n "$file" ] || die "Could not find a Node.js build for $arch."
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -) || die "Node.js checksum mismatch."
  rm -rf /usr/local/lib/nodejs; mkdir -p /usr/local/lib/nodejs; tar -xJf "$tmp/$file" -C /usr/local/lib/nodejs --strip-components=1
  ln -sf /usr/local/lib/nodejs/bin/node /usr/local/bin/node; rm -rf "$tmp"
  node_ok || die "Node.js installation failed."
}
write_json() { node -e 'const f=process.argv[1];require("fs").writeFileSync(f,JSON.stringify(JSON.parse(process.argv[2]),null,2));' "$1" "$2"; }

# ------------------------------------------------- HTTPS helpers (Let's Encrypt via Caddy)
c_warn() { printf '\033[33m%s\033[0m\n' "$*"; }
public_ip() {   # public_ip 4|6 -> this server's public address as seen from the internet (empty if unknown)
  local u ip
  for u in https://api64.ipify.org https://ifconfig.me/ip https://icanhazip.com; do
    ip="$(curl -"$1" -fsS --max-time 6 "$u" 2>/dev/null | tr -d '[:space:]' || true)"
    if [ "$1" = 4 ] && [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then echo "$ip"; return 0; fi
    if [ "$1" = 6 ] && [[ "$ip" == *:* ]] && [[ "$ip" =~ ^[0-9a-fA-F:]+$ ]]; then echo "$ip"; return 0; fi
  done
  return 0
}
resolve() {     # resolve 4|6 domain -> the DNS records the outside world sees (public resolver first, system resolver as fallback)
  local out="" rt="A"; [ "$1" = 6 ] && rt="AAAA"
  if command -v dig >/dev/null; then out="$(dig +short +time=3 +tries=1 @1.1.1.1 "$rt" "$2" 2>/dev/null | grep -E '^[0-9a-fA-F:.]+$' || true)"; fi
  if [ -z "$out" ]; then out="$(getent "ahostsv$1" "$2" 2>/dev/null | awk '{print $1}' | grep -vi '^::ffff:' | sort -u || true)"; fi
  echo "$out"
}
dns_check() {   # prints a report; returns 1 if anything would stop Let's Encrypt from validating the domain
  local d="$1" warn=0 s4 s6 r4 r6 ip
  s4="$(public_ip 4)"; s6="$(public_ip 6)"; r4="$(resolve 4 "$d")"; r6="$(resolve 6 "$d")"
  echo "    This server's public IPv4 : ${s4:-could not detect}"
  echo "    This server's public IPv6 : ${s6:-none}"
  echo "    $d  A    records : $(echo "${r4:-none}" | tr '\n' ' ')"
  echo "    $d  AAAA records : $(echo "${r6:-none}" | tr '\n' ' ')"
  if [ -z "$r4" ] && [ -z "$r6" ]; then
    c_warn "  ! WARNING: $d has no DNS records yet. Create an A record pointing to ${s4:-this server IP}."; warn=1
  else
    if [ -n "$r4" ]; then
      if [ -z "$s4" ]; then c_warn "  ! WARNING: could not detect this server's public IPv4, so the A record cannot be verified."; warn=1
      else for ip in $r4; do [ "$ip" = "$s4" ] || { c_warn "  ! WARNING: A record $ip does not match this server ($s4). Let's Encrypt would validate against the wrong machine."; warn=1; }; done; fi
    fi
    if [ -n "$r6" ]; then
      for ip in $r6; do
        if [ -z "$s6" ] || [ "${ip,,}" != "${s6,,}" ]; then
          c_warn "  ! WARNING: AAAA (IPv6) record $ip does not match this server (${s6:-no IPv6}). Let's Encrypt prefers IPv6, so this usually makes issuance FAIL. Fix or delete the AAAA record."; warn=1
        fi
      done
    fi
    if [ -z "$r4" ]; then c_warn "  ! WARNING: only an AAAA record exists; IPv4-only visitors cannot reach the panel."; warn=1; fi
    c_info "    (If you use Cloudflare, set the record to 'DNS only' (grey cloud) until the certificate is issued.)"
  fi
  return "$warn"
}
port_in_use() { command -v ss >/dev/null && ss -ltnpH "( sport = :$1 )" 2>/dev/null | grep -qv caddy; }
open_firewall() {
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    ask_yn "ufw firewall is active. Allow ports 80 and 443?" "y" && { ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; c_ok "ufw: ports 80/443 opened."; }
  elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    ask_yn "firewalld is active. Allow HTTP and HTTPS?" "y" && { firewall-cmd --permanent --add-service=http --add-service=https >/dev/null; firewall-cmd --reload >/dev/null; c_ok "firewalld: HTTP/HTTPS opened."; }
  else c_info "No active ufw/firewalld found. If your hosting provider has a cloud firewall, open ports 80 and 443 there."; fi
}

# ------------------------------------------------------------------ update mode
NO_LXC=0; SKIP_LXC=0; YES=0; UPDATE=0; for __arg in "$@"; do case "$__arg" in --no-lxc) NO_LXC=1;; --skip-lxc-test) SKIP_LXC=1;; -y|--yes) YES=1;; --update) UPDATE=1;; esac; done
if [ "$UPDATE" = 1 ]; then
  c_info "Updating code (data is kept)..."
  if [ -f /etc/systemd/system/stratus-panel.service ]; then
    PD="$(sed -n 's|^ExecStart=.* \(.*\)/server.js|\1|p' /etc/systemd/system/stratus-panel.service)"; [ -d "$PD" ] || die "Cannot find the installed panel."
    cp -r "$SRC/panel/." "$PD/"; [ -n "${PANEL_DIR:-}" ] && install_cli; systemctl restart stratus-panel
  fi
  if [ -f /etc/systemd/system/wings.service ]; then
    WD="$(sed -n 's|^ExecStart=.* \(.*\)/wings.js|\1|p' /etc/systemd/system/wings.service)"; [ -d "$WD" ] || die "Cannot find the installed Wings."
    cp -r "$SRC/wings/." "$WD/"; systemctl restart wings
  fi
  c_ok "Updated."; exit 0
fi

banner
echo "What do you want to install?"
echo "  1) Panel only   (web UI + API)"
echo "  2) Wings only   (a node that runs game servers)"
echo "  3) Both on this machine"
ask CHOICE "Choose 1, 2 or 3" "3"
case "$CHOICE" in 1) DO_PANEL=1; DO_WINGS=0;; 2) DO_PANEL=0; DO_WINGS=1;; 3) DO_PANEL=1; DO_WINGS=1;; *) die "Invalid choice.";; esac

NODE_URL=""; NODE_TOKEN=""; DOMAIN=""; USE_DOCKER=0; LE_EMAIL=""; LE_STAGING=0
if [ "$DO_PANEL" = 1 ]; then
  echo; c_info "== Panel settings =="
  ask PANEL_DIR  "Install directory"         "/opt/stratus";            check_path "Install directory" "$PANEL_DIR"
  ask PANEL_DATA "Data directory (database)" "/var/lib/stratus";        check_path "Data directory" "$PANEL_DATA"
  ask ADMIN_USER "Admin username" "admin"; check_name "Username" "$ADMIN_USER"
  ask_secret ADMIN_PASS "Admin password (min 8 chars)"
  if ask_yn "Set up free HTTPS with Let's Encrypt (automatic certificates + renewal, needs a domain)?" "n"; then
    ask DOMAIN "Domain name, e.g. panel.example.com"; DOMAIN="${DOMAIN,,}"
    [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "That does not look like a domain name."
    ask LE_EMAIL "Email for Let's Encrypt expiry notices (optional, press Enter to skip)" ""
    [ -z "$LE_EMAIL" ] || [[ "$LE_EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "That does not look like an email address."
    ask_yn "Use Let's Encrypt STAGING first (test certificates: no rate limits, browsers will warn)? Good for a dry run." "n" && LE_STAGING=1
    echo; c_info "Checking DNS for $DOMAIN ..."
    while true; do
      if dns_check "$DOMAIN"; then c_ok "  DNS looks good."; break; fi
      echo; echo "  [r] re-check DNS (after fixing it)   [c] continue anyway   [a] abort"
      ask DNS_CHOICE "  Choice" "r"
      case "$DNS_CHOICE" in r|R) echo; continue;; c|C) c_warn "  Continuing. Certificate issuance will fail until DNS is fixed (Caddy retries automatically)."; break;; *) die "Aborted. Point $DOMAIN at this server and run the installer again.";; esac
    done
    for P in 80 443; do
      if port_in_use "$P"; then c_warn "  ! WARNING: port $P is already used by another program (nginx/Apache?). Caddy needs ports 80 and 443."; ask_yn "  Continue anyway?" "n" || die "Stop the other web server or choose plain HTTP, then re-run."; fi
    done
    PANEL_HOST="127.0.0.1"; PANEL_PORT="8080"; TRUST_PROXY=true
  else
    ask PANEL_HOST "Listen address (127.0.0.1 = local only, 0.0.0.0 = everywhere)" "0.0.0.0"
    ask PANEL_PORT "Panel port" "8080"; check_port "Panel port" "$PANEL_PORT"; TRUST_PROXY=false
    c_info "Plain HTTP: put an HTTPS reverse proxy in front before exposing the panel to the internet."
  fi
fi
DB_CHOICE=3
if [ "$DO_PANEL" = 1 ]; then
  echo; c_info "== Databases for game servers (optional) =="
  echo "  Lets users create a MySQL/MariaDB database per server (for plugins, bots, websites)."
  echo "  1) Install MariaDB on this machine and connect it to the panel"
  echo "  2) Install only the MariaDB client (I will add my own database server in Settings)"
  echo "  3) Skip (no per-server databases for now)"
  ask DB_CHOICE "Choose 1, 2 or 3" "3"; [[ "$DB_CHOICE" =~ ^[123]$ ]] || die "Invalid choice."
  if [ "$DB_CHOICE" = 1 ] && ! command -v apt-get >/dev/null && ! command -v dnf >/dev/null && ! command -v yum >/dev/null; then die "Automatic MariaDB server setup works on Debian/Ubuntu and Fedora/RHEL. Choose 2 or 3 here."; fi
fi
SFTP=0
if [ "$DO_WINGS" = 1 ]; then
  if ask_yn "Enable SFTP file access for servers on this node (OpenSSH; FileZilla and WinSCP)?" "y"; then SFTP=1; fi
fi
if [ "$DO_WINGS" = 1 ]; then
  echo; c_info "== Wings settings =="
  ask WINGS_DIR  "Install directory"      "/opt/wings";      check_path "Install directory" "$WINGS_DIR"
  ask WINGS_DATA "Server files directory" "/var/lib/wings";  check_path "Server files directory" "$WINGS_DATA"
  if [ "$DO_PANEL" = 1 ]; then DEF_HOST="127.0.0.1"; else DEF_HOST="0.0.0.0"; fi
  ask WINGS_HOST "Listen address" "$DEF_HOST"
  ask WINGS_PORT "Wings port" "9090"; check_port "Wings port" "$WINGS_PORT"
  if [ "$DO_PANEL" = 1 ]; then NODE_TOKEN="$(rand_hex 24)"; c_info "Generated a node token (the panel uses it automatically)."
  else ask NODE_TOKEN "Node token (empty = generate one)" ""; [ -n "$NODE_TOKEN" ] || NODE_TOKEN="$(rand_hex 24)"; fi
  [[ "$NODE_TOKEN" =~ ^[A-Za-z0-9_-]{16,}$ ]] || die "Token must be 16+ characters: letters, digits, _ -"
  USE_DOCKER=1   # Docker is required for Wings: it isolates servers and enforces memory, CPU and process limits
fi
if [ "$DO_PANEL" = 1 ] && [ "$DO_WINGS" = 0 ]; then
  echo; c_info "== First node (optional) =="
  ask NODE_URL "Wings URL, e.g. http://10.0.0.5:9090 (empty = add later in the panel)" ""
  if [ -n "$NODE_URL" ]; then ask NODE_TOKEN "That node's token"; [[ "$NODE_URL" =~ ^https?://[^[:space:]/]+(:[0-9]+)?$ ]] || die "Bad node URL."; [[ "$NODE_TOKEN" =~ ^[A-Za-z0-9_-]{16,}$ ]] || die "Bad token."; fi
fi
if [ "$DO_PANEL" = 1 ] && [ "$DO_WINGS" = 1 ]; then
  [ "$WINGS_HOST" = "0.0.0.0" ] && NODE_URL="http://127.0.0.1:$WINGS_PORT" || NODE_URL="http://$WINGS_HOST:$WINGS_PORT"
fi

preflight
echo; c_info "Summary"
[ "$DO_PANEL" = 1 ] && echo "  Panel: $PANEL_DIR (data $PANEL_DATA) admin=$ADMIN_USER  $([ -n "$DOMAIN" ] && echo "https://$DOMAIN via Caddy + Let's Encrypt$([ "$LE_STAGING" = 1 ] && echo ' (STAGING)')" || echo "http://$PANEL_HOST:$PANEL_PORT")"
[ "$DO_PANEL" = 1 ] && echo "  Databases: $([ "$DB_CHOICE" = 1 ] && echo 'install MariaDB here' || { [ "$DB_CHOICE" = 2 ] && echo 'MariaDB client only' || echo 'skipped'; })"
[ "$SFTP" = 1 ] && echo "  SFTP: OpenSSH on this node (per-server logins created from the Files tab)"
[ "$DO_WINGS" = 1 ] && echo "  Wings: $WINGS_DIR (files $WINGS_DATA) on $WINGS_HOST:$WINGS_PORT docker=yes"
ask_yn "Continue?" "y" || die "Cancelled."

# --------------------------------------------------------------- dependencies
section "Installing dependencies"
step "Base system packages" pkg_install "curl ca-certificates openssl tar xz-utils gzip iproute2 dnsutils procps gnupg" "curl ca-certificates openssl tar xz gzip iproute bind-utils procps-ng gnupg2" "curl ca-certificates openssl tar xz gzip iproute2 bind procps-ng gnupg"
step "Node.js 22" install_node; c_ok "Node.js $(node -v)"
if [ "$DO_WINGS" = 1 ]; then
  step "Docker Engine (enabled at boot)" install_docker
fi

verify_requirements
# ----------------------------------------------------------------- the panel
if [ "$DO_PANEL" = 1 ]; then
  c_info "Installing the panel..."
  id stratus >/dev/null 2>&1 || useradd --system --home "$PANEL_DATA" --shell /usr/sbin/nologin stratus
  install -d -o stratus -g stratus -m 700 "$PANEL_DATA"; install -d -m 755 "$PANEL_DIR/panel"; cp -r "$SRC/panel/." "$PANEL_DIR/panel/"; install_cli
  install -d -m 750 -g stratus /etc/stratus
  write_json /etc/stratus/config.json "{\"host\":\"$PANEL_HOST\",\"port\":$PANEL_PORT,\"data_dir\":\"$PANEL_DATA\",\"trust_proxy\":$TRUST_PROXY}"
  chown root:stratus /etc/stratus/config.json; chmod 640 /etc/stratus/config.json
  RUNP=(runuser -u stratus -- env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings "$PANEL_DIR/panel/server.js")
  printf '%s' "$ADMIN_PASS" | "${RUNP[@]}" --create-admin "$ADMIN_USER"          # password goes via stdin, never on a command line
  if [ -n "$NODE_URL" ] && [ "$DO_WINGS" = 0 ]; then "${RUNP[@]}" --add-node "Node 1" "$NODE_URL" "$NODE_TOKEN"; fi
  if [ -n "$NODE_URL" ] && [ "$DO_WINGS" = 1 ]; then "${RUNP[@]}" --add-node "Local node" "$NODE_URL" "$NODE_TOKEN"; fi
  [ -n "$DOMAIN" ] && "${RUNP[@]}" --set-app-url "https://$DOMAIN"          # used in password-reset / invitation emails
  if [ "$DB_CHOICE" != 3 ]; then
    c_info "Setting up MariaDB..."
    if [ "$DB_CHOICE" = 1 ]; then
      install_mariadb server
      systemctl enable --now mariadb 2>/dev/null || systemctl enable --now mysql 2>/dev/null || systemctl enable --now mysqld 2>/dev/null || die "Could not start the MariaDB service."
      DBBIN="$(command -v mariadb || command -v mysql)"; DBPASS="$(rand_hex 16)"
      "$DBBIN" -e "CREATE USER IF NOT EXISTS 'stratus_admin'@'127.0.0.1' IDENTIFIED BY '$DBPASS'; ALTER USER 'stratus_admin'@'127.0.0.1' IDENTIFIED BY '$DBPASS'; GRANT ALL PRIVILEGES ON *.* TO 'stratus_admin'@'127.0.0.1' WITH GRANT OPTION; FLUSH PRIVILEGES;" \
        || die "Could not create the panel's database account (MariaDB root login failed). Add the database host manually in Settings."
      printf '%s' "$DBPASS" | "${RUNP[@]}" --add-dbhost "Local MariaDB" 127.0.0.1 3306 stratus_admin; unset DBPASS
      c_ok "MariaDB is installed and connected (it listens on this machine only)."
    else install_mariadb client; fi
  fi
  cat > /etc/systemd/system/stratus-panel.service <<UNIT
[Unit]
Description=Stratus Panel
After=network.target

[Service]
User=stratus
Group=stratus
Environment=STRATUS_CONFIG=/etc/stratus/config.json
Environment=NODE_OPTIONS=--no-warnings
ExecStart=/usr/local/bin/node $PANEL_DIR/panel/server.js
Restart=always
RestartSec=3
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$PANEL_DATA

[Install]
WantedBy=multi-user.target
UNIT
fi

# --------------------------------------------------------------------- Wings
if [ "$DO_WINGS" = 1 ]; then
  c_info "Installing Wings..."
  id wings >/dev/null 2>&1 || useradd --system --home "$WINGS_DATA" --shell /usr/sbin/nologin wings
  usermod -aG docker wings   # members of the docker group can control Docker, which is root-equivalent: the wings user is only used by the node daemon
  install -d -m 755 "$WINGS_DIR"; install -d -o wings -g wings -m 750 "$WINGS_DATA"; install -d -m 750 -g wings /etc/wings
  cp -r "$SRC/wings/." "$WINGS_DIR/"
  write_json /etc/wings/config.json "{\"token\":\"$NODE_TOKEN\",\"host\":\"$WINGS_HOST\",\"port\":$WINGS_PORT,\"data_dir\":\"$WINGS_DATA\",\"docker\":true,\"require_container\":true}"
  chown root:wings /etc/wings/config.json; chmod 640 /etc/wings/config.json
  command -v tar >/dev/null || die "tar is required for backups."
  cat > /etc/systemd/system/wings.service <<UNIT
[Unit]
Description=Wings (Stratus node daemon)
After=network.target docker.service
Requires=docker.service

[Service]
User=wings
Group=wings
Environment=WINGS_CONFIG=/etc/wings/config.json
ExecStart=/usr/local/bin/node $WINGS_DIR/wings.js
Restart=always
RestartSec=3
KillMode=mixed
TimeoutStopSec=90

[Install]
WantedBy=multi-user.target
UNIT
fi

if [ "$SFTP" = 1 ]; then step "SFTP access (OpenSSH)" install_sftp; fi

# --------------------------------------------------------------------- Caddy
if [ -n "$DOMAIN" ]; then
  c_info "Installing Caddy (automatic Let's Encrypt certificates)..."
  if ! command -v caddy >/dev/null; then
    if command -v apt-get >/dev/null; then
      pkg_install "debian-keyring debian-archive-keyring apt-transport-https curl gnupg" "" ""
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
      apt-get update -y >/dev/null; apt-get install -y caddy
    elif command -v dnf >/dev/null; then dnf install -y 'dnf-command(copr)' && dnf copr enable -y @caddy/caddy && dnf install -y caddy
    elif command -v pacman >/dev/null; then pacman -Sy --noconfirm --needed caddy
    else die "Cannot install Caddy automatically here. Install it and add: $DOMAIN { reverse_proxy 127.0.0.1:$PANEL_PORT }"; fi
  fi
  LE_DIR="https://acme-v02.api.letsencrypt.org/directory"; [ "$LE_STAGING" = 1 ] && LE_DIR="https://acme-staging-v02.api.letsencrypt.org/directory"
  mkdir -p /etc/caddy; touch /etc/caddy/Caddyfile
  {
    echo "# Managed by the Stratus installer. Re-running it overwrites this file."
    echo "$DOMAIN {"
    echo "	tls {"
    echo "		issuer acme {"
    echo "			dir $LE_DIR"
    [ -n "$LE_EMAIL" ] && echo "			email $LE_EMAIL"
    echo "		}"
    echo "	}"
    echo "	encode gzip"
    echo "	reverse_proxy 127.0.0.1:$PANEL_PORT {"
    echo "		flush_interval -1"
    echo "	}"
    echo "}"
  } > /etc/caddy/stratus.caddy
  grep -qxF "import /etc/caddy/stratus.caddy" /etc/caddy/Caddyfile || printf '\nimport /etc/caddy/stratus.caddy\n' >> /etc/caddy/Caddyfile
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || die "Caddy rejected the generated configuration (/etc/caddy/stratus.caddy). Run: caddy validate --config /etc/caddy/Caddyfile"
  open_firewall
  systemctl enable caddy >/dev/null 2>&1 || true
fi

# --------------------------------------------------------------------- start
systemctl daemon-reload
[ "$DO_WINGS" = 1 ] && [ "$NO_LXC" != 1 ] && step "LXC containers (VPS)" install_lxc
[ "$DO_WINGS" = 1 ] && systemctl enable --now wings.service
[ "$DO_PANEL" = 1 ] && systemctl enable --now stratus-panel.service
sleep 2; FAIL=0
if [ "$DO_WINGS" = 1 ]; then
  systemctl is-active --quiet docker || { c_err "Docker is not running: journalctl -u docker -n 50"; FAIL=1; }
  su -s /bin/sh wings -c 'docker info >/dev/null 2>&1' || { c_err "The wings user cannot reach Docker. Try: sudo systemctl restart docker wings"; FAIL=1; }
  curl -fsS -H "Authorization: Bearer $NODE_TOKEN" "http://127.0.0.1:$WINGS_PORT/health" >/dev/null 2>&1 \
    || { [ "$WINGS_HOST" != "0.0.0.0" ] && [ "$WINGS_HOST" != "127.0.0.1" ] && curl -fsS -H "Authorization: Bearer $NODE_TOKEN" "http://$WINGS_HOST:$WINGS_PORT/health" >/dev/null 2>&1; } \
    || { c_err "Wings is not answering. Check: journalctl -u wings -n 50"; FAIL=1; }
  if [ "$NO_LXC" != 1 ] && [ "$SKIP_LXC" != 1 ] && command -v lxc-create >/dev/null 2>&1; then
    c_info "LXC self-test"; lxc_selftest || { c_err "LXC self-test failed. Run: sudo stratus doctor"; FAIL=1; }
  fi
fi
if [ "$DO_PANEL" = 1 ]; then
  curl -fsS "http://127.0.0.1:$PANEL_PORT/healthz" >/dev/null 2>&1 || { c_err "Panel is not answering. Check: journalctl -u stratus-panel -n 50"; FAIL=1; }
fi
CERT_OK=0
if [ -n "$DOMAIN" ]; then
  systemctl restart caddy
  c_info "Requesting the Let's Encrypt certificate for $DOMAIN (up to ~90 seconds)..."
  CURL_TLS=(); [ "$LE_STAGING" = 1 ] && CURL_TLS=(-k)
  for _ in $(seq 1 45); do
    if curl -fsS "${CURL_TLS[@]}" --max-time 5 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/healthz" >/dev/null 2>&1; then CERT_OK=1; break; fi; sleep 2
  done
  if [ "$CERT_OK" = 1 ]; then
    c_ok "HTTPS is working."
    echo | openssl s_client -connect 127.0.0.1:443 -servername "$DOMAIN" 2>/dev/null | openssl x509 -noout -issuer -enddate 2>/dev/null | sed 's/^/    /' || true
  else
    c_warn "The certificate was not issued yet. This almost always means DNS or ports 80/443 are not reachable from the internet."
    echo "    Look at:  journalctl -u caddy -n 40 --no-pager"
    echo "    Caddy keeps retrying automatically; once DNS is correct it will succeed without re-running the installer."
  fi
fi

echo
if [ "$FAIL" = 0 ]; then c_ok "Done!"; else c_err "Installed, but something did not start (see above)."; fi
if [ "$DO_PANEL" = 1 ]; then
  if [ -n "$DOMAIN" ]; then URL="https://$DOMAIN"; else H="$PANEL_HOST"; [ "$H" = "0.0.0.0" ] && H="$(hostname -I 2>/dev/null | awk '{print $1}')"; URL="http://${H:-localhost}:$PANEL_PORT"; fi
  echo "  Panel:   $URL   (login: $ADMIN_USER)"
  echo "  Logs:    journalctl -u stratus-panel -f"
  [ -z "$DOMAIN" ] && echo "  Email:   open Settings in the panel to set the panel URL and SMTP server (needed for reset links and invitations)."
  [ "$DB_CHOICE" = 2 ] && echo "  Databases: add your MySQL/MariaDB server in Settings -> Database hosts."
  echo "  Command line:  sudo stratus doctor   (health check)   |   sudo stratus help"
  echo "  Reset an admin password later:  echo 'NEWPASS' | sudo -u stratus env STRATUS_CONFIG=/etc/stratus/config.json node $PANEL_DIR/panel/server.js --reset-password NAME"
fi
if [ "$DO_WINGS" = 1 ]; then
  echo "  Wings:   $WINGS_HOST:$WINGS_PORT   logs: journalctl -u wings -f"
  if [ "$DO_PANEL" = 0 ]; then
    echo; echo "  Add this node in the panel (Nodes -> Add node):"
    echo "     URL:   http://<this-machine-ip>:$WINGS_PORT"; echo "     Token: $NODE_TOKEN"
    echo "  Open port $WINGS_PORT only to the panel's IP address (Wings speaks plain HTTP)."
  else echo "  A node named 'Local node' was added to the panel automatically."; fi
fi
if [ -n "$DOMAIN" ]; then
  echo "  HTTPS:   Let's Encrypt certificate via Caddy, renewed automatically (about every 60 days). Ports 80 and 443 must stay open."
  [ "$LE_STAGING" = 1 ] && c_warn "  You chose STAGING: browsers will show a warning. For a real certificate, re-run the installer and answer 'n' to staging."
fi
if [ "$FAIL" = 0 ]; then
  printf '\n%s' "$C_YEL"
  cat <<'ROCKET'
                 ,
                / \
               /   \        S T R A T U S
              |  ▲  |       is online.
              |  |  |
             /|  |  |\
            / |  |  | \
           '  '--'--'  '
            ~~~~~~~~~~~~
ROCKET
  printf '%s' "$C_RST"
  local url="http://<this-server>:${PANEL_PORT:-8080}"
  [ -n "$DOMAIN" ] && url="https://$DOMAIN"
  [ "$DO_PANEL" = 1 ] && summary_box "Your Stratus install" "Panel      $url" "Login      ${ADMIN_USER:-admin}" "Logs       journalctl -u stratus-panel -f" "Install log $LOG"
  [ "$DO_WINGS" = 1 ] && summary_box "Wings (node)" "Listening  ${WINGS_HOST:-127.0.0.1}:${WINGS_PORT:-9090}" "Logs       journalctl -u wings -f" "Docker     $(docker --version 2>/dev/null | cut -d, -f1)"
  echo
fi
exit "$FAIL"
