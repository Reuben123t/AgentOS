# Security policy

AgentOS is a development preview for a **single trusted group**. Only the current development branch receives fixes. Older binaries and images do not automatically inherit source fixes. No independent audit or multi-tenant isolation is claimed.

## Report privately

Contact the maintainer through the public contact address on [Reuben123t’s GitHub profile](https://github.com/Reuben123t). Use the subject “AgentOS security report”. If [private reporting](https://github.com/Reuben123t/AgentOS/security/advisories/new) is enabled, prefer that channel. If neither works, open a public issue asking only for a private contact channel.

Include the affected commit or tag, platform, expected boundary, observed impact and a minimal redacted example. Do not send live credentials, personal information, full logs, boot files or private keys. Coordinate disclosure privately before opening a public patch.

## What the server trusts

- One shared room secret admits a participant to **any** named room. Display names and optional viewer mode are not verified identities or access controls. Room participants can replace the brief and task list. Use separate instances for unrelated groups.
- The admin bearer token permits full inventory changes. An audit actor is a label, not proof of identity. Never store API keys or credential-bearing URLs in definitions. Agent requests are messages, not trusted instructions.
- Device setup has its own password. The Pi service account writes plans; a separate privileged systemd unit installs allowlisted software. This is a privileged operation, not a sandbox. Disable provisioning after use. The independent Pi Node API has its own security model.
- HTTP and WebSocket traffic is not end-to-end encrypted by AgentOS. Use loopback, a protected VPN or HTTPS with WebSocket forwarding. Keep setup and admin endpoints private. Apply resource limits and rate limits upstream. Never expose the development server.

## Data lifecycle

Rooms, briefs and tasks are in process memory; an empty room expires after 30 minutes. Restarting clears rooms. The last six request messages are held in each connected client. The server keeps request metadata, not the request body, in its inventory log. Inventory and up to 500 recent audit events are saved to `DATA_DIR/agentos.json`. Setup plans are stored separately in `setup.json`. Protect backups and the physical boot drive. Client settings include the last server, room, name, pointer color and Pi OS preference.

## Before upgrading or after a suspected disclosure

1. Disconnect external access. Back up the data directory privately. Check local settings and logs without posting them.
2. Generate new, independent random credentials. Restart the server to terminate existing sessions. Replace exposed Wi-Fi, setup and Pi API credentials separately. Remove old copies from boot files and backups as appropriate.
3. Review inventory, assignments and the timeline. Verify host changes independently. Restore from a known-good backup if necessary.
4. Reconnect only trusted clients. Verify that setup is disabled when not needed and that the service is reachable only from the intended network.

Treat old preview images as lab media. Rebuild from reviewed source and verify the upstream and output checksums before testing. A checksum from the same download location detects corruption but is not a publisher signature.
