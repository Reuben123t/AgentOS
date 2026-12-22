#!/usr/bin/env bash
set -euo pipefail

STAMP=/var/lib/agentos-firstboot.done
[[ -e "$STAMP" ]] && exit 0

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git nodejs npm openssl network-manager avahi-daemon python3 python3-venv python3-pip pipx

if ! id agentos >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/agentos --shell /usr/sbin/nologin agentos
fi
install -d -m 0700 -o agentos -g "$(id -gn agentos)" /var/lib/agentos
umask 077
if ! id pinode >/dev/null 2>&1; then
  password="$(openssl rand -hex 16)"
  useradd --create-home --shell /bin/bash --groups sudo,audio pinode
  printf 'pinode:%s\n' "$password" | chpasswd
  printf 'AgentOS Pi login\nuser: pinode\npassword: %s\n' "$password" > /boot/agentos-credentials.txt
  chmod 0600 /boot/agentos-credentials.txt
fi
install -d -m 0755 /opt/agentos
umask 022
tar -xf /usr/local/share/agentos-source.tar -C /opt/agentos
install -d -m 0700 /etc/agentos
if [[ ! -f /etc/agentos/server.env ]]; then
  umask 077
  printf 'ROOM_SECRET=%s\nADMIN_TOKEN=%s\nSETUP_PASSWORD=%s\nDEVICE_ID=agentos-%s\nPORT=8787\nHOST=0.0.0.0\nSETUP_ENABLED=1\nDATA_DIR=/var/lib/agentos\nONBOARDING_HOST=10.42.0.1\nHOTSPOT_SSID=AgentOS-%s\nHOTSPOT_PASSWORD=%s\n' \
    "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" "$(openssl rand -hex 16)" "$(openssl rand -hex 4)" "$(openssl rand -hex 2)" "$(openssl rand -hex 12)" > /etc/agentos/server.env
fi
source /etc/agentos/server.env
umask 077
printf 'AgentOS device setup\nID: %s\nSetup password: %s\nWi-Fi SSID: %s\nWi-Fi password: %s\nSetup URL: http://%s:8787\n' "$DEVICE_ID" "$SETUP_PASSWORD" "$HOTSPOT_SSID" "$HOTSPOT_PASSWORD" "$ONBOARDING_HOST" > /boot/agentos-device-setup.txt
chmod 0600 /boot/agentos-device-setup.txt

umask 022
cd /opt/agentos
# The server is built on first boot, so the TypeScript build toolchain is
# required here. Runtime-only pruning would make the first boot fail.
npm ci --ignore-scripts --workspace @agentos/collab-server
npm run build -w @agentos/collab-server
install -m 0644 deploy/agentos-server-native.service /etc/systemd/system/agentos-server.service
install -m 0755 install-media/agentos-hotspot.sh /usr/local/sbin/agentos-hotspot
install -m 0755 install-media/agentos-setup-runner.sh /usr/local/sbin/agentos-setup-runner
install -m 0644 install-media/agentos-hotspot.service /etc/systemd/system/agentos-hotspot.service
install -m 0644 install-media/agentos-setup.service /etc/systemd/system/agentos-setup.service
install -m 0644 install-media/agentos-setup.path /etc/systemd/system/agentos-setup.path
hostnamectl set-hostname "agentos" || true
systemctl daemon-reload
systemctl enable --now --no-block agentos-server.service agentos-setup.path
systemctl enable --now agentos-hotspot.service
systemctl enable agentos-setup.service
systemctl enable --now avahi-daemon.service || true
umask 077
lan_ips="$(hostname -I 2>/dev/null || true)"
printf 'AgentOS device setup\nID: %s\nSetup password: %s\nWi-Fi SSID: %s\nWi-Fi password: %s\nLAN IPs: %s\nSetup URLs: http://10.42.0.1:8787/setup %s\n' "$DEVICE_ID" "$SETUP_PASSWORD" "$HOTSPOT_SSID" "$HOTSPOT_PASSWORD" "$lan_ips" "$(printf '%s' "$lan_ips" | awk '{for(i=1;i<=NF;i++) printf "http://%s:8787/setup ", $i}')" > /boot/agentos-device-setup.txt
chmod 0600 /boot/agentos-device-setup.txt
touch "$STAMP"
