# AgentOS install media

This directory builds two different artifacts:

- `agentos-x86_64.iso`: bootable Debian x86_64 netinst ISO with AgentOS setup
  files under `/AGENTOS`.
- `agentos-raspberry-pi-arm64.img.xz`: Raspberry Pi 4 USB/SD image. A Pi does
  not boot a conventional PC ISO, so this is intentionally an `.img.xz`.

The media contains the AgentOS bootstrap scripts. It does not contain room
secrets, admin tokens, SSH keys, or API keys. Those are entered on first boot.

Build from the repository root:

```bash
./install-media/build-media.sh
```

The output directory defaults to `../AgentOS-artifacts` (outside the Git
checkout). The build never writes to a block device. Flashing is a separate,
manual step after verifying the device with `lsblk`.

## Flashing

For x86:

```bash
sudo dd if=agentos-x86_64.iso of=/dev/sdX bs=4M status=progress conv=fsync
```

For Raspberry Pi:

```bash
xz -dc agentos-raspberry-pi-arm64.img.xz | sudo dd of=/dev/sdX bs=4M status=progress conv=fsync
```

Replace `/dev/sdX` only after checking it is the separate target drive. Do not
use the existing Pi drive `/dev/sdb` unless it has been deliberately backed up
and selected for replacement.

## Keyboard-free LAN setup

After first boot, the Pi writes `/boot/agentos-device-setup.txt` with its generated setup password, Wi-Fi credentials, and current LAN addresses. It serves an interactive portal at `http://10.42.0.1:8787/setup`; the same path is available through the Pi's Ethernet or upstream LAN address.

The password-gated portal lets the user choose Omarchy (x86-64 only), Kali, or Ubuntu, then select Git/SSH, Node.js, Python, build tools, Ollama, and Aider. The selected setup runs in the background and reports progress in the browser. The active OS is prepared in place; replacing it with another distribution still requires a separate, explicitly confirmed image flash.

The hotspot uses NetworkManager shared mode on the detected Wi-Fi adapter. Ethernet remains available through normal DHCP, and Avahi advertises the device as `agentos.local` when the LAN provides mDNS.
