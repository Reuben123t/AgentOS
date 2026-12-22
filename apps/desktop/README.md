# AgentOS desktop

The same React workspace runs in a Tauri 2 window or a local Vite development tab. Start the [collaboration server](../../services/collab-server/README.md) first. Run commands from the repository root.

## Build and run

Install Node 22 or 24, Rust stable and the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/). Linux needs WebKitGTK 4.1 development headers; Windows needs the C++ build tools and WebView2.

```sh
npm ci
npm run desktop:dev
```

Don't also start Vite: Tauri launches it on port 1420. For installers run `npm run desktop:build` on the target operating system. Look under `apps/desktop/src-tauri/target/release/bundle/`. A successful browser build is not a native packaging test.

## Join and share

Use an HTTPS server origin without a path or a query, or loopback for local testing. Each window consumes one seat. The client stores the server address, room, display name, color and preferred Pi OS locally. It does not save the room secret, admin token or Pi token to settings. Closing the window ends its session.

The colored cursors use coordinates relative to the workspace. Similar window sizes give the closest alignment. Requests are a live discussion feed; no worker executes them. Admin data is loaded separately. Do not put credentials in the brief, request feed or inventory.

## Optional Pi Node console

**Pi Node** calls `/api/status` and optionally `/api/agentos/status` on a **separate** Pi Node API with `X-Pi-Token`. Use a trusted endpoint, for example `http://pi-node.local:8080` on an isolated LAN. The Pi service must allow the client origin. This is different from the AgentOS server on port 8787. OS selections here are notes for a future flash, not an installer.
