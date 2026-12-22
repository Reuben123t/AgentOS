# AgentOS

**AgentOS is a server-backed collaboration program**, not a web site. Teams of up to four use native Windows/Linux desktop clients to share a room, see one another's pointers, work from one task board, and request work from configured AI agents.

The repository is public. The running server is yours: deploy it on an Omarchy machine, a private Linux server, or another controlled host.

## Features

- Windows and Linux desktop app (Tauri)
- Dedicated Socket.IO collaboration server with a strict **four-member room limit**
- Live labelled pointers, shared brief, tasks, and AI work-request lane
- Admin-token protected VM inventory and team assignment
- Admin-managed named AI-agent configurations (Ollama, OpenAI-compatible, or a custom bridge)
- Persistent VM/agent configuration stored only on the server volume
- Omarchy setup script and systemd user service
- Native **Pi Node Console** inside the Windows/Linux/Omarchy client (Pi metrics, jobs, and AgentOS bridge state)

## Architecture

```text
Windows/Linux AgentOS clients ── TLS/VPN ── AgentOS server (Omarchy/Linux)
                                               ├─ rooms + live pointers
                                               ├─ VM assignment inventory
                                               └─ agent configuration inventory
```

A VM assignment is deliberately only an assignment record and connection reference. It does **not** provision a VM, store SSH keys, or grant shell access. Connect a cloud/VM provider only through a separately reviewed provider adapter.


## Pi Node Console (Windows, Linux, and Omarchy)

The **Pi Node** button in the native AgentOS app connects directly to your Pi over the LAN—no browser tab and no Cloudflare tunnel required.

1. Open AgentOS on Windows, Linux, or Omarchy.
2. Select **Pi Node**.
3. Enter `http://pi-node.local:8080` and the Pi API token from your Pi Node credentials file.
4. Select **Connect / Refresh**.

The Pi token stays in application memory for that session; it is not written to the repository or server. The console shows Pi load, RAM, temperature, disk/network details, active jobs, and AgentOS bridge status.

## Server requirements

- Node 22+ for a direct run, or Podman for the container run
- `ROOM_SECRET` — required for every client connection
- `ADMIN_TOKEN` — required for VM and agent administration
- A public HTTPS reverse proxy/tunnel for remote users. Set `PUBLIC_URL` to that origin and keep `ROOM_SECRET` separate; the secret is sent through Socket.IO authentication, never as part of the URL.

Do not expose the server directly to the internet without TLS and authentication. For a temporary public URL, install `cloudflared` on the server host and run:

```bash
cloudflared tunnel --url http://127.0.0.1:8787
```

Use the printed `https://*.trycloudflare.com` URL in the desktop app, and share the independently generated `ROOM_SECRET`. This URL changes when the tunnel restarts. For a stable URL, use a named Cloudflare Tunnel or an HTTPS reverse proxy and set `PUBLIC_URL` accordingly.

## Quick local server run

```bash
cp .env.example .env
# Set unique ROOM_SECRET and ADMIN_TOKEN values.
npm install
npm run build -w @agentos/collab-server
npm run start -w @agentos/collab-server
```

Then open the desktop app, enter the public HTTPS server URL, room name, room secret, and display name. The app holds the room secret only in memory; never commit it or put it in a GitHub release.

## Omarchy server setup

On a dedicated Omarchy host, clone this public repository and run:

```bash
omarchy pkg add podman
./scripts/setup-omarchy-server.sh
```

The script prompts locally for the room secret and admin token, stores them in `~/.config/agentos-server.env` with owner-only permissions, builds the server container, and enables `agentos-server.service` as a user service.

Useful commands:

```bash
systemctl --user status agentos-server
journalctl --user -u agentos-server -f
systemctl --user restart agentos-server
```

For an always-on host, enable lingering for the dedicated server user from an administrator account:

```bash
sudo loginctl enable-linger <agentos-server-user>
```

## Admin panel

In the desktop app:

1. Connect to the server as usual.
2. Select **Admin** and enter `ADMIN_TOKEN`. It remains only in app memory.
3. Register a VM using an inventory/reference endpoint.
4. Assign an available VM to a team member in the current room.
5. Add an AI agent definition. See [`config/agents.example.json`](config/agents.example.json).

Agent definitions contain no provider API keys. Put credentials only in the controlled server-side agent bridge you choose to run.

## Native builds

GitHub Actions builds Windows and Linux installers on their own runners. Push a version tag to create a GitHub Release with the installers:

```bash
git tag v0.1.1
git push origin v0.1.1
```

The **Release desktop clients** workflow attaches Linux AppImage/DEB and Windows MSI/EXE assets to the release. The existing **Desktop builds** workflow remains available for branch build artifacts.

```bash
npm run check
npm run build
npm run desktop:build
```

## Boot media

The repository also contains a reproducible installer-media builder in
[`install-media/`](install-media/). It creates a bootable x86_64 Debian
installer ISO and a separate Raspberry Pi 4 ARM64 image. The generated images
are published as assets on the GitHub Releases page; they are deliberately not
stored in Git because they are large binary files.

## Keyboard-free device setup

On the Pi, read `/boot/agentos-device-setup.txt` for the generated setup password and current Wi-Fi/LAN address. From any computer connected to the Pi hotspot, Ethernet, or the same LAN, open `http://<device-ip>:8787/setup`. The portal lets you choose Omarchy (x86-64 PC only), Kali, or Ubuntu, then installs development essentials and optional local coding agents. It is password-gated and safe to retry. OS replacement is not performed from the running system; it requires a separately confirmed image flash so the active disk cannot be erased accidentally.
