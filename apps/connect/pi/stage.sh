#!/bin/bash
# Build for an existing AgentOS remote-access Pi installation, never a raw disk.
set -Eeuo pipefail
umask 077
root=$(realpath "${1:?read-only Pi root mount}")
boot=$(realpath "${2:?firmware mount}")
out=$(realpath -m "${3:?new local staging folder}")
src=$(cd "$(dirname "$0")/.." && pwd)
remote="$root/usr/local/lib/agentos-remote"
test -f "$root/etc/systemd/system/agentos-remote.service"
test -f "$root/opt/agentos/node_modules/socket.io/package.json"
test -f "$remote/network.py"
grep -q '^ts serve .*--tcp=8787 ' "$remote/connect"
grep -q 'console=tty1 ' "$boot/cmdline.txt"
if grep -qE 'systemd\.(run|unit)=' "$boot/cmdline.txt"; then exit 1; fi
mkdir "$out" "$out/package" "$out/stage"
cp "$src/"{index.html,server.mjs} "$src/pi/agentos-connect.service" "$out/package/"
(cd "$out/package"; sha256sum agentos-connect.service index.html server.mjs > SHA256SUMS; tar czf ../stage/agentos-connect.tgz SHA256SUMS agentos-connect.service index.html server.mjs)
cd "$out/stage"
cp "$boot/cmdline.txt" connect-original.txt
sed 's/console=tty1 /quiet loglevel=3 logo.nologo vt.global_cursor_default=0 consoleblank=0 systemd.show_status=false /' connect-original.txt > connect-normal.txt
digest(){ sha256sum "$1" | cut -d' ' -f1; }
sed -e "s/@ORIGINAL@/$(digest connect-original.txt)/" -e "s/@NORMAL@/$(digest connect-normal.txt)/" -e "s/@PAYLOAD@/$(digest agentos-connect.tgz)/" -e "s/@CONNECT@/$(digest "$remote/connect")/" -e "s/@NETWORK@/$(digest "$remote/network.py")/" "$src/pi/install.in" > agentos-connect.sh
bash -n agentos-connect.sh
chmod +x agentos-connect.sh
printf '%s %s\n' "$(cat connect-normal.txt)" 'systemd.run=/boot/firmware/agentos-connect.sh systemd.run_success_action=reboot systemd.run_failure_action=poweroff systemd.unit=kernel-command-line.target' > cmdline.txt
sha256sum agentos-connect* connect-* cmdline.txt > ../SHA256SUMS
