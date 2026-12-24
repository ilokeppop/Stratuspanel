#!/usr/bin/env bash
# Stratus Panel installer - asks a few questions, then installs everything.
#   sudo bash install.sh            fresh install (panel, Wings, or both)
#   sudo bash install.sh --update   copy new code from this folder and restart services (keeps all data)
# Needs systemd. Supports Debian/Ubuntu (apt), Fedora/RHEL (dnf/yum) and Arch (pacman).
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_MAJOR=22

c_ok()   { printf '\033[32m%s\033[0m\n' "$*"; }
c_info() { printf '\033[36m%s\033[0m\n' "$*"; }
c_err()  { printf '\033[31m%s\033[0m\n' "$*" >&2; }
die()    { c_err "Error: $*"; exit 1; }
ask() { local __v="$1" __q="$2" __d="${3-}" __a; if [ -n "$__d" ]; then read -r -p "$__q [$__d]: " __a || true; __a="${__a:-$__d}"; else read -r -p "$__q: " __a || true; fi; printf -v "$__v" '%s' "$__a"; }
ask_yn() { local __a; read -r -p "$1 [$2]: " __a || true; __a="${__a:-$2}"; [[ "$__a" =~ ^[Yy] ]]; }
ask_secret() {
  local __v="$1" __q="$2" __a __b
  while true; do
    read -r -s -p "$__q: " __a || true; echo
    [ "${#__a}" -ge 8 ] || { c_err "At least 8 characters, please."; continue; }
    read -r -s -p "Repeat it: " __b || true; echo
    [ "$__a" = "$__b" ] && break || c_err "Does not match, try again."
  done
  printf -v "$__v" '%s' "$__a"
}
check_port() { [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -ge 1 ] && [ "$2" -le 65535 ] || die "$1 must be a port number (1-65535)."; }
check_name() { [[ "$2" =~ ^[A-Za-z0-9_.-]{3,32}$ ]] || die "$1 must be 3-32 characters: letters, digits, _ . -"; }
check_path() { [[ "$2" =~ ^/[A-Za-z0-9_./-]*$ ]] || die "$1 must be an absolute path using only letters, digits and _ . / -"; }
rand_hex() { openssl rand -hex "${1:-24}"; }

[ "$(id -u)" -eq 0 ] || die "Run this installer as root (sudo bash install.sh)."
command -v systemctl >/dev/null || die "systemd is required."
[ -d "$SRC/panel" ] && [ -d "$SRC/wings" ] || die "Run this from the folder that contains panel/ and wings/."

pkg_install() {   # pkg_install <apt names> | <dnf names> | <pacman names>
  local apt="$1" rpm="$2" arch="$3"
  if command -v apt-get >/dev/null; then export DEBIAN_FRONTEND=noninteractive; apt-get update -y >/dev/null; apt-get install -y $apt
  elif command -v dnf >/dev/null; then dnf install -y $rpm
  elif command -v yum >/dev/null; then yum install -y $rpm
  elif command -v pacman >/dev/null; then pacman -Sy --noconfirm --needed $arch
  else die "Unsupported package manager. Install manually: $apt"; fi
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

# ------------------------------------------------------------------ update mode
if [ "${1-}" = "--update" ]; then
  c_info "Updating code (data is kept)..."
  if [ -f /etc/systemd/system/stratus-panel.service ]; then
    PD="$(sed -n 's|^ExecStart=.* \(.*\)/server.js|\1|p' /etc/systemd/system/stratus-panel.service)"; [ -d "$PD" ] || die "Cannot find the installed panel."
    cp -r "$SRC/panel/." "$PD/"; systemctl restart stratus-panel
  fi
  if [ -f /etc/systemd/system/wings.service ]; then
    WD="$(sed -n 's|^ExecStart=.* \(.*\)/wings.js|\1|p' /etc/systemd/system/wings.service)"; [ -d "$WD" ] || die "Cannot find the installed Wings."
    cp -r "$SRC/wings/." "$WD/"; systemctl restart wings
  fi
  c_ok "Updated."; exit 0
fi

cat <<'BANNER'

  ╔═══════════════════════════════════════╗
  ║   Stratus Panel installer             ║
  ║   Panel + Wings (node daemon)         ║
  ╚═══════════════════════════════════════╝

BANNER
echo "What do you want to install?"
echo "  1) Panel only   (web UI + API)"
echo "  2) Wings only   (a node that runs game servers)"
echo "  3) Both on this machine"
ask CHOICE "Choose 1, 2 or 3" "3"
case "$CHOICE" in 1) DO_PANEL=1; DO_WINGS=0;; 2) DO_PANEL=0; DO_WINGS=1;; 3) DO_PANEL=1; DO_WINGS=1;; *) die "Invalid choice.";; esac

NODE_URL=""; NODE_TOKEN=""; DOMAIN=""; USE_DOCKER=0
if [ "$DO_PANEL" = 1 ]; then
  echo; c_info "== Panel settings =="
  ask PANEL_DIR  "Install directory"         "/opt/stratus";            check_path "Install directory" "$PANEL_DIR"
  ask PANEL_DATA "Data directory (database)" "/var/lib/stratus";        check_path "Data directory" "$PANEL_DATA"
  ask ADMIN_USER "Admin username" "admin"; check_name "Username" "$ADMIN_USER"
  ask_secret ADMIN_PASS "Admin password (min 8 chars)"
  if ask_yn "Set up automatic HTTPS with Caddy (needs a domain pointing at this server, ports 80+443 open)?" "n"; then
    ask DOMAIN "Domain name, e.g. panel.example.com"; [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "That does not look like a domain name."
    PANEL_HOST="127.0.0.1"; PANEL_PORT="8080"; TRUST_PROXY=true
  else
    ask PANEL_HOST "Listen address (127.0.0.1 = local only, 0.0.0.0 = everywhere)" "0.0.0.0"
    ask PANEL_PORT "Panel port" "8080"; check_port "Panel port" "$PANEL_PORT"; TRUST_PROXY=false
    c_info "Plain HTTP: put an HTTPS reverse proxy in front before exposing the panel to the internet."
  fi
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
  if ask_yn "Run game servers inside Docker containers (isolation + memory limits)?" "n"; then USE_DOCKER=1; fi
fi
if [ "$DO_PANEL" = 1 ] && [ "$DO_WINGS" = 0 ]; then
  echo; c_info "== First node (optional) =="
  ask NODE_URL "Wings URL, e.g. http://10.0.0.5:9090 (empty = add later in the panel)" ""
  if [ -n "$NODE_URL" ]; then ask NODE_TOKEN "That node's token"; [[ "$NODE_URL" =~ ^https?://[^[:space:]/]+(:[0-9]+)?$ ]] || die "Bad node URL."; [[ "$NODE_TOKEN" =~ ^[A-Za-z0-9_-]{16,}$ ]] || die "Bad token."; fi
fi
if [ "$DO_PANEL" = 1 ] && [ "$DO_WINGS" = 1 ]; then
  [ "$WINGS_HOST" = "0.0.0.0" ] && NODE_URL="http://127.0.0.1:$WINGS_PORT" || NODE_URL="http://$WINGS_HOST:$WINGS_PORT"
fi

echo; c_info "Summary"
[ "$DO_PANEL" = 1 ] && echo "  Panel: $PANEL_DIR (data $PANEL_DATA) admin=$ADMIN_USER  $([ -n "$DOMAIN" ] && echo "https://$DOMAIN via Caddy" || echo "http://$PANEL_HOST:$PANEL_PORT")"
[ "$DO_WINGS" = 1 ] && echo "  Wings: $WINGS_DIR (files $WINGS_DATA) on $WINGS_HOST:$WINGS_PORT docker=$([ "$USE_DOCKER" = 1 ] && echo yes || echo no)"
ask_yn "Continue?" "y" || die "Cancelled."

# --------------------------------------------------------------- dependencies
echo; c_info "Installing system packages..."
pkg_install "curl ca-certificates openssl tar xz-utils gzip" "curl ca-certificates openssl tar xz gzip" "curl ca-certificates openssl tar xz gzip"
install_node; c_ok "Node.js $(node -v)"
if [ "$DO_WINGS" = 1 ] && [ "$USE_DOCKER" = 1 ] && ! command -v docker >/dev/null; then
  ask_yn "Docker is not installed. Install it with the official script from get.docker.com?" "y" && curl -fsSL https://get.docker.com | sh || die "Docker is required for Docker mode."
fi

# ----------------------------------------------------------------- the panel
if [ "$DO_PANEL" = 1 ]; then
  c_info "Installing the panel..."
  id stratus >/dev/null 2>&1 || useradd --system --home "$PANEL_DATA" --shell /usr/sbin/nologin stratus
  install -d -o stratus -g stratus -m 700 "$PANEL_DATA"; install -d -m 755 "$PANEL_DIR/panel"; cp -r "$SRC/panel/." "$PANEL_DIR/panel/"
  install -d -m 750 -g stratus /etc/stratus
  write_json /etc/stratus/config.json "{\"host\":\"$PANEL_HOST\",\"port\":$PANEL_PORT,\"data_dir\":\"$PANEL_DATA\",\"trust_proxy\":$TRUST_PROXY}"
  chown root:stratus /etc/stratus/config.json; chmod 640 /etc/stratus/config.json
  RUNP=(runuser -u stratus -- env STRATUS_CONFIG=/etc/stratus/config.json node --no-warnings "$PANEL_DIR/panel/server.js")
  printf '%s' "$ADMIN_PASS" | "${RUNP[@]}" --create-admin "$ADMIN_USER"          # password goes via stdin, never on a command line
  if [ -n "$NODE_URL" ] && [ "$DO_WINGS" = 0 ]; then "${RUNP[@]}" --add-node "Node 1" "$NODE_URL" "$NODE_TOKEN"; fi
  if [ -n "$NODE_URL" ] && [ "$DO_WINGS" = 1 ]; then "${RUNP[@]}" --add-node "Local node" "$NODE_URL" "$NODE_TOKEN"; fi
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
  [ "$USE_DOCKER" = 1 ] && usermod -aG docker wings
  install -d -m 755 "$WINGS_DIR"; install -d -o wings -g wings -m 750 "$WINGS_DATA"; install -d -m 750 -g wings /etc/wings
  cp -r "$SRC/wings/." "$WINGS_DIR/"
  write_json /etc/wings/config.json "{\"token\":\"$NODE_TOKEN\",\"host\":\"$WINGS_HOST\",\"port\":$WINGS_PORT,\"data_dir\":\"$WINGS_DATA\",\"docker\":$([ "$USE_DOCKER" = 1 ] && echo true || echo false)}"
  chown root:wings /etc/wings/config.json; chmod 640 /etc/wings/config.json
  command -v tar >/dev/null || die "tar is required for backups."
  cat > /etc/systemd/system/wings.service <<UNIT
[Unit]
Description=Wings (Stratus node daemon)
After=network.target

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

# --------------------------------------------------------------------- Caddy
if [ -n "$DOMAIN" ]; then
  c_info "Installing Caddy for automatic HTTPS..."
  if ! command -v caddy >/dev/null; then
    if command -v apt-get >/dev/null; then
      pkg_install "debian-keyring debian-archive-keyring apt-transport-https curl gnupg" "" ""
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
      apt-get update -y >/dev/null; apt-get install -y caddy
    elif command -v dnf >/dev/null; then dnf install -y 'dnf-command(copr)' && dnf copr enable -y @caddy/caddy && dnf install -y caddy
    elif command -v pacman >/dev/null; then pacman -Sy --noconfirm --needed caddy
    else die "Cannot install Caddy automatically on this system; install it and add: $DOMAIN { reverse_proxy 127.0.0.1:$PANEL_PORT }"; fi
  fi
  mkdir -p /etc/caddy; touch /etc/caddy/Caddyfile
  grep -q "# stratus-panel $DOMAIN" /etc/caddy/Caddyfile || cat >> /etc/caddy/Caddyfile <<CADDY

# stratus-panel $DOMAIN
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$PANEL_PORT {
		flush_interval -1
	}
}
CADDY
  systemctl enable caddy >/dev/null 2>&1 || true; systemctl restart caddy
fi

# --------------------------------------------------------------------- start
systemctl daemon-reload
[ "$DO_WINGS" = 1 ] && systemctl enable --now wings.service
[ "$DO_PANEL" = 1 ] && systemctl enable --now stratus-panel.service
sleep 2; FAIL=0
if [ "$DO_WINGS" = 1 ]; then
  curl -fsS -H "Authorization: Bearer $NODE_TOKEN" "http://127.0.0.1:$WINGS_PORT/health" >/dev/null 2>&1 \
    || { [ "$WINGS_HOST" != "0.0.0.0" ] && [ "$WINGS_HOST" != "127.0.0.1" ] && curl -fsS -H "Authorization: Bearer $NODE_TOKEN" "http://$WINGS_HOST:$WINGS_PORT/health" >/dev/null 2>&1; } \
    || { c_err "Wings is not answering. Check: journalctl -u wings -n 50"; FAIL=1; }
fi
if [ "$DO_PANEL" = 1 ]; then
  curl -fsS "http://127.0.0.1:$PANEL_PORT/healthz" >/dev/null 2>&1 || { c_err "Panel is not answering. Check: journalctl -u stratus-panel -n 50"; FAIL=1; }
fi

echo
if [ "$FAIL" = 0 ]; then c_ok "Done!"; else c_err "Installed, but something did not start (see above)."; fi
if [ "$DO_PANEL" = 1 ]; then
  if [ -n "$DOMAIN" ]; then URL="https://$DOMAIN"; else H="$PANEL_HOST"; [ "$H" = "0.0.0.0" ] && H="$(hostname -I 2>/dev/null | awk '{print $1}')"; URL="http://${H:-localhost}:$PANEL_PORT"; fi
  echo "  Panel:   $URL   (login: $ADMIN_USER)"
  echo "  Logs:    journalctl -u stratus-panel -f"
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
[ -n "$DOMAIN" ] && echo "  HTTPS:   Caddy gets the certificate automatically; DNS for $DOMAIN must point here and ports 80/443 must be open."
exit "$FAIL"
