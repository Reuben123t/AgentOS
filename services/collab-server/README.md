# Hosting AgentOS

Start with the [two-tab demo](../../README.md#try-it-locally). For a long-running process, run the following from the repository root as a dedicated, non-root user:

```sh
npm ci
npm run init:local
npm run build -w @agentos/collab-server
npm run start -w @agentos/collab-server
```

Expect `GET /health` on `127.0.0.1:8787` to return `ok: true` and `maxMembers: 4`. Do not run the watch server alongside it.

## Configuration

Process environment takes precedence over the root `.env`, then a working-directory `.env`. Keep these files owner-only. Restart the process after editing.

- **ROOM_SECRET** is required. **ADMIN_TOKEN** is optional; omit it to disable administration. Use independently generated random values, at least 16 characters each. Setup uses a third credential.
- **HOST** defaults to `127.0.0.1`. **PORT** defaults to `8787`. On a private network prefer a specific VPN address rather than all interfaces.
- **DATA_DIR** defaults to `./data` relative to the process. With npm workspaces this is normally `services/collab-server/data`. Set an absolute path for production.
- **PUBLIC_URL** is optional advertised metadata. It does not provide TLS, create a tunnel or restrict traffic.
- **CORS_ORIGIN** replaces the default list of local Vite and Tauri origins. Use comma-separated exact client origins, not the server address. Default: `http://localhost:1420,http://127.0.0.1:1420,tauri://localhost,http://tauri.localhost,https://tauri.localhost`. Origin filtering is not authentication.
- Leave **SETUP_ENABLED** unset on ordinary servers. The [image setup service](../../install-media/README.md) is required to consume plans.

## Administration

Connect to the room, choose **Admin**, enter the token and select **Load**. The snapshot is refreshed after changes; use Load to pick up another administrator's edits. Close Admin to clear its token. Use non-secret inventory references, not embedded credentials. Release a VM before assigning it again.

The API expects `Authorization: Bearer <ADMIN_TOKEN>` and JSON for writes. Reads: `GET /api/v1/mission-control`, `/api/v1/vms`, `/api/v1/agents`, `/api/v1/workspaces`. Create a VM or workspace with POST. VM operations use POST under `/api/v1/vms/:id/` with `assign`, `release` or `action`. Assignment needs `room` and `assignedTo`. Actions update inventory only. `PUT /api/v1/agents` **replaces the entire list**; see the [tested example](../../config/agents.example.json). No inference provider or execution bridge is included.

## Private deployment

Terminate HTTPS at a reverse proxy that supports WebSocket upgrades on `/socket.io/`. Preserve the client Origin. Bind the backend to loopback on that host. Limit connections and request rates at the edge. Keep the admin routes behind a trusted network and never forward device setup routes to the public internet. Don't expose the Vite development server.

On Omarchy, install Podman with `omarchy pkg add podman`, then run `./scripts/setup-omarchy-server.sh` as the dedicated user. It builds the image, uses host networking, reads `~/.config/agentos-server.env`, mounts `~/.local/share/agentos`, and enables a user service. The default is host loopback. Inspect it with `systemctl --user status agentos-server` and `journalctl --user -u agentos-server`. Restart after changing the env file. To run after logout an administrator can enable user lingering.

## Recovery

- **Can't join:** check HTTP health, WebSocket forwarding, exact origin, room secret and open tabs. A room admits four connections, not four unique names.
- **Invalid config:** stop the service. Save a private backup of the data directory, restore a known-good `agentos.json` with the original ownership and restart. Never replace a damaged file with empty data unless you mean to reset inventory.
- **Lost secret:** replace it in the service environment, restart to disconnect sessions and share the new room secret privately. Give admin access separately. See [retention and incident response](../../SECURITY.md).
