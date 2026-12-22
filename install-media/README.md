# AgentOS hardware lab · experimental

For a software-only trial, use the [local demo](../README.md#try-it-locally). These are two **different** artifacts. Do not boot a PC ISO on a Pi.

- **agentos-raspberry-pi-arm64.img.xz** — Raspberry Pi OS Lite ARM64 with a first-boot service for Pi 4. Requires Ethernet with DHCP and internet for packages and npm. The hotspot is not the initial uplink.
- **agentos-x86_64.iso** — Debian netinst with an extra `/AGENTOS` directory. Install Debian normally first. Inspect the bundled `agentos-setup` script before running it as root on the installed system: it fetches the current repository, builds a Podman server and installs a system service. This path does not provide the Pi portal.

These instructions describe source, not older published images. The media builder, firmware boot, Wi-Fi country configuration and first-boot flow need verification on real hardware. Do not depend on unattended setup for recovery.

## Build in a dedicated empty directory

Linux prerequisites: Bash, curl, sha256sum, uv, Podman, network access and enough free space for two expanded images plus the downloads. Obtain checksums independently from [Debian](https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/) and [Raspberry Pi](https://www.raspberrypi.com/software/operating-systems/). Verify vendor signatures where available. Set **DEBIAN_URL** to the selected amd64 netinst ISO and **DEBIAN_SHA256** and **PI_SHA256** to its digest and the compressed Lite ARM64 digest, respectively. The Pi download defaults to the vendor's latest image. To select a specific image, put it in the output directory as `test-pi.img.xz`.

```sh
./install-media/build-media.sh ../agentos-media-candidate
(cd ../agentos-media-candidate && sha256sum -c SHA256SUMS)
```

The build uses regular files, not a target disk. A mismatch must stop the build. Don't substitute the hash of an untrusted download for the vendor's digest. Package mirrors, image releases and build tools can change: this isn't a bit-for-bit reproducible build.

**Flashing erases the selected drive.** Back up the target, unplug unrelated drives, confirm model and capacity, then use Raspberry Pi Imager → Use custom for the Pi image. Use a dedicated disposable device and enable write verification. Never flash the active system drive.

## First boot and credentials

1. Attach Ethernet and power. Allow time for package installation and compilation. The image embeds a snapshot of selected server sources and the npm lockfile, not the previous release's server binary.
2. Retrieve `/boot/agentos-device-setup.txt` privately from the **Linux root filesystem**. It is not necessarily on the FAT partition visible to Windows. Use a trusted local console or power down safely and mount the root partition on a Linux machine. New `pinode` account credentials, if generated, are in `/boot/agentos-credentials.txt`. Protect physical access, change the login password and remove copies after use.
3. On an isolated network open `http://agentos.local:8787/setup` or use the DHCP address. If the hotspot is active, join with its generated key and visit `http://10.42.0.1:8787/setup`. These are plaintext HTTP addresses. Never forward them publicly.
4. Unlock with the device setup password. A profile is a preference, **not** an OS install. Omarchy is unavailable on ARM64. The runner adds selected tools to the existing system. An empty selection does not remove packages. Aider runs through pipx as pinode. Ollama must already be installed by the operator; selecting it enables the service and downloads a model. Configure agent definitions separately.
5. The server runs as `agentos`. The systemd path unit watches for queued plans; the service retries queued/running work at boot. Failed or blocked plans need attention and a new submission. Don't edit a running plan. Use the room secret from the protected `/etc/agentos/server.env` for collaboration, not the Wi-Fi or setup password.

## Diagnose and close setup

Review locally: `systemctl status agentos-firstboot agentos-server agentos-hotspot agentos-setup.path` and `journalctl -u agentos-setup -b`. Verify regional Wi-Fi settings, network connectivity, disk space and time. A device may need a console if first boot fails before it writes credentials.

After completion set `SETUP_ENABLED=0` in the private environment file, restart `agentos-server` and disable the setup path and service. Disable the hotspot unit and NetworkManager autoconnect profile if no longer needed. Keep this device off public networks. See [security policy](../SECURITY.md).
