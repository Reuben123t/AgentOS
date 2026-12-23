# AgentOS

**Host a shared workspace on a machine you control.**

[AgentOS Connect](apps/connect/README.md) is the five-person Pi room for phones and laptops. Open `http://<monitor-IP>:8788` on a trusted network. The separate desktop workbench below supports four people.

Run a release review, debug a Pi, or pair on a project. Everyone in the room can point at the same brief, tick off tasks and see the exact request someone wants to send to an AI tool. No model, cloud account or Raspberry Pi is required.

[Try it locally](#try-it-locally) · [Host a server](services/collab-server/README.md) · [Build the desktop app](apps/desktop/README.md) · [Pi lab](install-media/README.md) · [Contribute](CONTRIBUTING.md)

![AgentOS release review with three people, two live pointers, a project brief, four tasks and one AI work request](docs/workspace.png)

## Try it locally

Use **Node.js 22 or 24**, npm and Git. This runs the actual React client in a browser for development, without installing Rust.

```sh
git clone https://github.com/Reuben123t/AgentOS.git
cd AgentOS
npm ci
npm run init:local
npm run dev:server
```

In a second terminal, from the same folder:

```sh
npm run dev
```

1. Open [localhost:1420](http://localhost:1420) in two tabs. Leave **Server URL** at `http://127.0.0.1:8787`.
2. Enter the same room and the **ROOM_SECRET** from the root `.env` in both tabs. Pick different names and colors. Do **not** use the admin token to join.
3. Move a pointer in one tab. In the other, add “Verify the image checksum” and tick it off. Both copies should update.
4. Send a request such as “Draft a rollback checklist.” It appears in the room feed. **No prompt is sent to a model.**

The initializer keeps an existing `.env`. Check [server health](http://127.0.0.1:8787/health) if connection fails. Stop both terminals with Ctrl+C. **Copy out anything you need first**: the brief and tasks are temporary.

## Where it fits

- **Pairing and release reviews.** Four simultaneous connections per room, including extra tabs. The latest brief or task list wins; coordinate edits rather than expecting document merging.
- **Small infrastructure labs.** Use **Admin** to record a VM assignment, group workspaces and register agent definitions. Inventory actions don't operate a hypervisor or grant shell access.
- **Pi experiments.** The optional Pi Node panel reads a separate device API. The [experimental image builder](install-media/README.md) prepares an AgentOS server; it doesn't install that separate API.

This is an **early preview for one trusted team per server**. A shared room secret works across all rooms on that server. Names are self-selected. Use separate servers for separate trust boundaries. Keep the service on loopback or a protected network; [review security and retention](SECURITY.md) before sharing it.

## How it works

```text
React client in Tauri or local Vite
  ├── Socket.IO  →  live room: pointers, brief, tasks, requests
  ├── Admin HTTP →  Node server → private JSON inventory and event log
  └── Pi HTTP    →  separate Pi Node service (optional)
```

There is no hosted control plane. The server can run on the same laptop as the client. Windows and Linux are the desktop build targets. [Releases](https://github.com/Reuben123t/AgentOS/releases) vary by tag: **v0.1.3 contains media, not desktop installers**. The changes on this branch are not in those images.

## Help test the next release

Run `npm run verify` for type checks, server integration tests and a production frontend build. [Contributor instructions](CONTRIBUTING.md) cover the three-client browser test, native builds and how to report a reproducible result. Particularly useful: Windows/Linux reconnects and first-boot observations from real Pi 4 hardware.

[Roadmap](docs/roadmap.md) · [Changes](CHANGELOG.md) · [Security reports](SECURITY.md#report-privately)

**License:** No open-source license has been granted yet. Public visibility alone does not grant permission to redistribute the code.
