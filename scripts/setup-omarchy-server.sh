#!/usr/bin/env bash
set -euo pipefail
# Run as the dedicated non-root AgentOS server user on an Omarchy machine.
repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
command -v omarchy >/dev/null || { echo "Omarchy is required on this server."; exit 1; }
command -v podman >/dev/null || { echo "Install Podman first: omarchy pkg add podman"; exit 1; }
install -d -m 0700 "$HOME/.config" "$HOME/.local/share/agentos" "$HOME/.config/systemd/user"
if [[ ! -f "$HOME/.config/agentos-server.env" ]]; then
  umask 077
  read -rsp "Room secret: " room; echo
  read -rsp "Admin token: " admin; echo
  if [[ ! "$room" =~ ^[a-zA-Z0-9_-]{16,}$ || ! "$admin" =~ ^[a-zA-Z0-9_-]{16,}$ || "$room" == "$admin" ]]; then
    echo "Use two distinct random tokens (16+ letters, digits, - or _)." >&2
    exit 1
  fi
  cat > "$HOME/.config/agentos-server.env" <<ENV
ROOM_SECRET=$room
ADMIN_TOKEN=$admin
PORT=8787
DATA_DIR=/var/lib/agentos
ENV
fi
podman build -t agentos-server:latest "$repo_root"
install -m 0644 "$repo_root/deploy/agentos-server.service" "$HOME/.config/systemd/user/agentos-server.service"
systemctl --user daemon-reload
systemctl --user enable --now agentos-server.service
printf 'AgentOS server is running locally on port 8787. Put it behind your own authenticated HTTPS reverse proxy or VPN.\n'
