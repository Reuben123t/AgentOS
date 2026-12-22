#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
out_dir=${1:-"${repo_root%/*}/AgentOS-artifacts"}
mkdir -p "$out_dir"
out_dir=$(realpath "$out_dir")
: "${DEBIAN_SHA256:?Supply a trusted SHA256 digest for the Debian ISO}"
: "${PI_SHA256:?Supply a trusted SHA256 digest for the Pi OS image.xz}"
[[ "$DEBIAN_SHA256" =~ ^[a-fA-F0-9]{64}$ && "$PI_SHA256" =~ ^[a-fA-F0-9]{64}$ ]] || exit 1

echo "Building AgentOS media into: $out_dir"
echo "No block device will be opened or written."

echo "Downloading current Debian x86_64 netinst base and adding AgentOS files..."
if [[ ! -s "$out_dir/debian-netinst.iso" || "$(stat -c%s "$out_dir/debian-netinst.iso" 2>/dev/null || echo 0)" -lt 500000000 ]]; then
  curl -fL --retry 3 -C - -o "$out_dir/debian-netinst.iso" \
    "${DEBIAN_URL:-https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/debian-13.8.0-amd64-netinst.iso}"
fi
printf '%s  %s\n' "$DEBIAN_SHA256" "$out_dir/debian-netinst.iso" | sha256sum -c -
uv run --with pycdlib python - "$out_dir/debian-netinst.iso" "$out_dir/agentos-x86_64.iso" \
  "$repo_root/install-media/agentos-bootstrap.sh" "$repo_root/install-media/README.md" <<'PY'
import os
import sys
import pycdlib

source_iso, target_iso, setup, readme = sys.argv[1:]
iso = pycdlib.PyCdlib()
iso.open(source_iso)
try:
    iso.add_directory(iso_path='/AGENTOS', rr_name='AGENTOS')
    setup_fp = open(setup, 'rb')
    readme_fp = open(readme, 'rb')
    iso.add_fp(setup_fp, os.path.getsize(setup), iso_path='/AGENTOS/SETUP.SH;1', rr_name='agentos-setup')
    iso.add_fp(readme_fp, os.path.getsize(readme), iso_path='/AGENTOS/README.MD;1', rr_name='README.md')
    iso.write(target_iso)
    setup_fp.close()
    readme_fp.close()
finally:
    iso.close()
PY


podman run --rm --env PI_SHA256="$PI_SHA256" \
  --volume "$repo_root:/src:ro" \
  --volume "$out_dir:/out:rw" \
  --workdir / \
  docker.io/library/debian:13-slim \
  bash -euc '
    mkdir -p /build
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends \
      ca-certificates curl xz-utils e2fsprogs fdisk rsync git diffutils >/dev/null

    mkdir -p /build/pi
    cd /build/pi
    if [[ -s /out/test-pi.img.xz ]]; then
      cp /out/test-pi.img.xz raspios.img.xz
    else
      curl -fL --retry 3 -C - -o raspios.img.xz https://downloads.raspberrypi.com/raspios_lite_arm64_latest
    fi
    echo "$PI_SHA256  raspios.img.xz" | sha256sum -c -
    xz -dc raspios.img.xz > /out/agentos-raspberry-pi-work.img
    root_image=/out/agentos-raspberry-pi-work.img
    root_start=$(fdisk -l "$root_image" | awk "/agentos-raspberry-pi-work.img2/ {print \$2}")
    root_end=$(fdisk -l "$root_image" | awk "/agentos-raspberry-pi-work.img2/ {print \$3}")
    [[ "$root_start" =~ ^[0-9]+$ && "$root_end" =~ ^[0-9]+$ && "$root_end" -gt "$root_start" ]]
    root_count=$((root_end - root_start + 1))
    rootfs=/out/agentos-raspberry-pi-rootfs.ext4
    dd if="$root_image" of="$rootfs" bs=512 skip="$root_start" count="$root_count" status=none
    (cd /src && tar -cf /build/source.tar package.json package-lock.json services/collab-server/{package.json,tsconfig.json,src/index.ts,src/setup-portal.ts} deploy/agentos-server-native.service install-media/agentos-{setup.service,setup.path,hotspot.service,hotspot.sh,setup-runner.sh})
    put_file() {
      debugfs -w -R "write $1 $2" "$rootfs"
      debugfs -R "dump $2 /build/check" "$rootfs"
      cmp "$1" /build/check
    }
    put_file /build/source.tar /usr/local/share/agentos-source.tar
    put_file /src/install-media/pi-firstboot.sh /usr/local/sbin/agentos-firstboot
    debugfs -w -R "set_inode_field /usr/local/sbin/agentos-firstboot mode 0100755" "$rootfs"
    put_file /src/install-media/agentos-firstboot.service /etc/systemd/system/agentos-firstboot.service
    wants=/etc/systemd/system/multi-user.target.wants
    debugfs -w -R "mkdir $wants" "$rootfs" 2>/dev/null
    debugfs -w -R "symlink $wants/agentos-firstboot.service /etc/systemd/system/agentos-firstboot.service" "$rootfs"
    debugfs -R "stat $wants/agentos-firstboot.service" "$rootfs" | grep -q symlink
    dd if="$rootfs" of="$root_image" bs=512 seek="$root_start" conv=notrunc status=none
    xz -T0 -c "$root_image" > /out/agentos-raspberry-pi-arm64.img.xz
    rm -f "$root_image" "$rootfs"
    (cd /out && sha256sum agentos-x86_64.iso agentos-raspberry-pi-arm64.img.xz > SHA256SUMS)
  '

chmod 0644 "$out_dir"/{agentos-x86_64.iso,agentos-raspberry-pi-arm64.img.xz,SHA256SUMS}
echo "Created:"
ls -lh "$out_dir"/agentos-x86_64.iso "$out_dir"/agentos-raspberry-pi-arm64.img.xz "$out_dir"/SHA256SUMS
