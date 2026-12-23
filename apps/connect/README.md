# AgentOS Connect · five-person room

Connect is separate from the desktop server and its setup portal. It uses only the team password; it cannot unlock device settings. It does **not** need a cloud account or an internet connection for local use.

## Join

1. Put the Pi and your devices on the same trusted network (Ethernet to your router is simplest). If the recovery hotspot is active, join it with its existing Wi-Fi key first. That key is not the team password.
2. Open `http://<monitor-IP>:8788/` in a browser, replacing the placeholder with the IP on the monitor. Alternatively download **AgentOS-Connect.html** from the Connect release, open it locally in a browser and enter the IP. If your browser restricts local files, use the Pi URL instead.
3. Enter the displayed password and a unique name. You and four teammates can chat, share notes, exchange files, and see who is online. Use **Share notes** to publish edits. If someone saved first, review their version before merging your changes.
4. For private remote use, join the Pi's Tailscale network with permission to reach TCP 8788. Enter the Pi's Tailscale IPv4 address from the Tailscale app instead of its LAN IP. On the supported remote-access Pi image, the sign-in screen is on Ctrl+Alt+F8; return with Ctrl+Alt+F1. Do not forward either port to the public internet.

Treat everyone with the password as a trusted collaborator: names are not identities. Any member can read shared content, edit notes, remove files or attach an assistant. Do not open untrusted downloads. LAN uses plaintext HTTP/WebSockets; use a trusted isolated LAN or Tailscale. The service accepts private IPv4, loopback and Tailscale-range addresses, not public IPs. The monitor prefers a local address. A dash means no usable IP yet.

The room is in memory (last 100 messages, 20,000 characters of notes, 40 files, 5 MiB each, 25 MiB total). **Save important work before restarting.** A service restart clears the room and rotates its random password. Anyone who can see the monitor can join if they have network access.

## Optional laptop assistant

On a trusted laptop with Ollama, llama3.2, Node 22/24 and this repository, run `npm ci` once, then from the repository root:

```sh
node apps/connect/assist.mjs <Pi-IP>
```

Enter the team password in the terminal. Leave it running while the team needs **Ask AI**. Only explicit questions are forwarded to this companion, which uses local Ollama on 127.0.0.1:11434. Replies are shared. The companion does not take a seat. Ctrl+C stops it. No shell or file tools are exposed.

## Development

After `npm ci` run `node apps/connect/server.mjs` in a private terminal for a loopback-only room on port 8788. For a local demo exit with Ctrl+C. To build the downloadable HTML and test it (with port 8788 free and Playwright Chromium installed):

```sh
node apps/connect/bundle.mjs /tmp/AgentOS-Connect.html
node --test tests/connect.test.mjs
node tests/connect-ui.mjs /tmp/AgentOS-Connect.html
```

## Pi update source

This is an **incremental** update for the already provisioned ARM64 AgentOS remote-access layout, not a full image. It expects native Node and Socket.IO under /opt/agentos, a systemd first-boot stamp, and the existing recovery manager and Tailscale helper. It is not for a stock Pi OS disk. The older desktop and Pi release images do not include this update.

`apps/connect/pi/stage.sh ROOT_MOUNT FIRMWARE_MOUNT NEW_LOCAL_FOLDER` only builds a local staging directory. Review the existing system files, scripts and backups before using it. Its hashes and kernel command line are specific to the source device. Never publish that directory or use it on a different Pi. The firmware partition must be mounted at /boot/firmware by the Pi. To apply a reviewed matching build, copy the stage files to that partition, syncing the payload and installer before replacing cmdline.txt last. Verify SHA256SUMS after remounting. Leave power connected through the automatic restart. The one-time installer restores a normal command line before modifying the system. Check agentos-connect-status.txt on the firmware partition on failure.

The installer adds a dedicated systemd service on tty1, masks its login prompt and moves the existing remote prompts to tty8. The original kernel line is in connect-original.txt; the changed remote helpers are backed up in /var/backups/agentos-connect-v1. For rollback, from an authorized maintenance console disable and stop agentos-connect, unmask getty@tty1, restore the original helper files, remove the connect.conf remote drop-in, remove the 8788 Tailscale Serve rule, restore the saved kernel line and reboot. This is not a factory reset.
