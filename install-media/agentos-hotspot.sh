#!/usr/bin/env bash
set -euo pipefail
ENV=/etc/agentos/server.env
[[ -r "$ENV" ]] && . "$ENV"
: "${HOTSPOT_SSID:=AgentOS-Setup}"
: "${HOTSPOT_PASSWORD:?Missing generated Wi-Fi password}"
command -v nmcli >/dev/null || exit 0
nmcli radio wifi on || true
wifi_device="$(nmcli -t -f DEVICE,TYPE device | awk -F: '$2=="wifi"{print $1; exit}')"
[[ -n "$wifi_device" ]] || exit 0
if ! nmcli -t -f NAME connection show | grep -Fxq AgentOS-Hotspot; then
  nmcli connection add type wifi ifname "$wifi_device" con-name AgentOS-Hotspot ssid "$HOTSPOT_SSID"
fi
nmcli connection modify AgentOS-Hotspot connection.interface-name "$wifi_device" 802-11-wireless.mode ap 802-11-wireless.ssid "$HOTSPOT_SSID" ipv4.method shared ipv4.addresses 10.42.0.1/24 wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$HOTSPOT_PASSWORD" connection.autoconnect yes
nmcli connection up AgentOS-Hotspot
