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
