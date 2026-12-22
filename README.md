# AgentOS Collab

A small, self-hosted collaborative workspace for **up to four people and AI agents**. It ships as a desktop app for Windows and Linux, backed by a relay you control.

> This is a collaborative workstation application, not a replacement operating-system kernel. It keeps host-level file, terminal, and AI credentials under the local operator's control rather than silently sharing a whole computer.

## What works in the MVP

- Native **Windows** and **Linux** desktop builds via Tauri 2
- Room capacity hard-limited to **4 connected members**
- Live participant presence and labelled mouse pointers
- Shared project brief and shared task board
- AI work requests visible to every participant
- Room-secret authentication and self-hosted relay

## Quick start

### 1. Start the collaboration relay

```bash
cp .env.example .env
# edit ROOM_SECRET before sharing the server
npm install
npm run dev:server
```

The relay listens on `http://localhost:8787` by default and serves the browser app from the same address after `npm run build`.

### 2. Run the desktop client

```bash
npm run dev
# or native desktop development
npm run desktop:dev
```

Open **Connection**, enter the relay URL, room name, shared room secret, and your display name. Give those same room details to up to three other people.

### 3. Create installers

The GitHub Actions workflow builds each platform. Locally:

```bash
npm run desktop:build
```

Windows builds should be produced on Windows and Linux packages on Linux (or an equivalent CI runner).

## Public web deployment

The included `Dockerfile` serves both the website and the realtime relay on port `8787`:

```bash
docker build -t agentos-collab .
docker run -d --name agentos -p 8787:8787 --env ROOM_SECRET=replace-with-a-long-random-secret agentos-collab
```

Place it behind HTTPS (for example, Cloudflare Tunnel, Fly.io, Railway, Render, or your own reverse proxy). The browser app automatically uses its current HTTPS origin as the relay address.

## Security model

- The relay rejects a fifth active connection in any room.
- Set `ROOM_SECRET`; insecure empty-secret mode is only for local development.
- The server only keeps collaboration state in memory. Restarting it clears rooms.
- AI requests are collaboration records. An AI executor must be connected deliberately; this app does **not** grant remote users silent terminal or file-system access.

## Next production upgrades

1. Add persistent encrypted storage (Postgres + Redis).
2. Add identity/OAuth and per-workspace roles.
3. Add a reviewed local Agent Bridge for explicit file/terminal actions.
4. Add encrypted WebRTC screen sharing and signed audit logs.

## Repository layout

- `apps/desktop` — React/Vite Tauri desktop application
- `services/collab-server` — Socket.IO room relay
- `.github/workflows` — Windows and Linux build pipeline
