#!/usr/bin/env bash
set -euo pipefail

STAMP=/var/lib/agentos-firstboot.done
[[ -e "$STAMP" ]] && exit 0

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git nodejs npm openssl

install -d -m 0755 /opt /var/lib/agentos
if ! id pinode >/dev/null 2>&1; then
  password="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)"
  useradd --create-home --shell /bin/bash --groups sudo,audio pinode
  printf 'pinode:%s\n' "$password" | chpasswd
  printf 'AgentOS Pi login\nuser: pinode\npassword: %s\n' "$password" > /boot/agentos-credentials.txt
  chmod 0600 /boot/agentos-credentials.txt
fi
if [[ ! -d /opt/agentos/.git ]]; then
  git clone "${AGENTOS_REPO_URL:-https://github.com/Reuben123t/AgentOS.git}" /opt/agentos
fi

install -d -m 0700 /etc/agentos
if [[ ! -f /etc/agentos/server.env ]]; then
  umask 077
  printf 'ROOM_SECRET=%s\nADMIN_TOKEN=%s\nPORT=8787\nDATA_DIR=/var/lib/agentos\n' \
    "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > /etc/agentos/server.env
fi

cd /opt/agentos
npm ci --omit=dev
npm run build -w @agentos/collab-server
install -m 0644 deploy/agentos-server-native.service /etc/systemd/system/agentos-server.service
systemctl daemon-reload
systemctl enable --now agentos-server.service
touch "$STAMP"
