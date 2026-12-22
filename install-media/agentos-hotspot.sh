#!/usr/bin/env bash
set -euo pipefail
ENV=/etc/agentos/server.env
[[ -r "$ENV" ]] && . "$ENV"
: "${HOTSPOT_SSID:=AgentOS-Setup}"
: "${HOTSPOT_PASSWORD:=agentossetup}"
command -v nmcli >/dev/null || exit 0
nmcli radio wifi on || true
if ! nmcli -t -f NAME connection show | grep -Fxq AgentOS-Hotspot; then
  nmcli connection add type wifi ifname wlan0 con-name AgentOS-Hotspot ssid "$HOTSPOT_SSID"
fi
nmcli connection modify AgentOS-Hotspot 802-11-wireless.mode ap 802-11-wireless.ssid "$HOTSPOT_SSID" ipv4.method shared ipv4.addresses 10.42.0.1/24 wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$HOTSPOT_PASSWORD" connection.autoconnect yes
nmcli connection up AgentOS-Hotspot || true
