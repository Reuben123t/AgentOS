#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${AGENTOS_REPO_URL:-https://github.com/Reuben123t/AgentOS.git}"
INSTALL_DIR="${AGENTOS_INSTALL_DIR:-/opt/agentos}"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root (or use sudo): sudo agentos-setup"
  exit 1
fi

echo "AgentOS bootstrap"
echo "Repository: ${REPO_URL}"
read -r -p "Install AgentOS server on this machine? [y/N] " answer
[[ "${answer}" =~ ^[Yy]$ ]] || { echo "Cancelled."; exit 0; }

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git podman

if [[ -d "${INSTALL_DIR}/.git" ]]; then
  git -C "${INSTALL_DIR}" pull --ff-only
else
  install -d -m 0755 "$(dirname "${INSTALL_DIR}")"
  git clone "${REPO_URL}" "${INSTALL_DIR}"
fi

install -d -m 0700 /etc/agentos
if [[ ! -f /etc/agentos/server.env ]]; then
  umask 077
  read -r -s -p "AgentOS room secret: " room; echo
  read -r -s -p "AgentOS admin token: " admin; echo
  if [[ ! "$room" =~ ^[a-zA-Z0-9_-]{16,}$ || ! "$admin" =~ ^[a-zA-Z0-9_-]{16,}$ || "$room" == "$admin" ]]; then
    echo "Use two distinct random tokens (16+ letters, digits, - or _)." >&2
    exit 1
  fi
  printf 'ROOM_SECRET=%s\nADMIN_TOKEN=%s\nPORT=8787\nDATA_DIR=/var/lib/agentos\n' \
    "$room" "$admin" > /etc/agentos/server.env
fi

install -d -m 0755 /var/lib/agentos
cd "${INSTALL_DIR}"
podman build -t localhost/agentos-server:latest .
sed -e 's|%h/.config/agentos-server.env|/etc/agentos/server.env|g' \
    -e 's|%h/.local/share/agentos|/var/lib/agentos|g' \
    -e 's|WantedBy=default.target|WantedBy=multi-user.target|' \
    deploy/agentos-server.service > /etc/systemd/system/agentos-server.service
systemctl daemon-reload
systemctl enable --now agentos-server.service
echo "AgentOS server is running on port 8787. Put it behind HTTPS or a VPN before exposing it publicly."
