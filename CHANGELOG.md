# Changelog

## Unreleased

- Join a room from a clean checkout with a generated local environment. Server defaults to loopback. Use a distinct random credential of at least 16 characters per role.
- Keep admin inventory and audit data on authenticated HTTP routes. Protect device status and disable provisioning by default. Setup QR points to the portal, not a Wi-Fi credential.
- Fix clearing the shared brief, duplicate request entries, disconnected pointers, session resets, and assignment release. Idle rooms expire after 30 minutes.
- Write inventory atomically, preserve malformed files, and reject duplicate agent IDs. The checked-in examples match the API.
- Change Pi first boot and provisioning: dedicated service user, systemd queue, explicit package failures, operator-installed Ollama prerequisite. Rebuild media; existing installations do not migrate automatically.
- Add real-client integration tests, browser coverage, CI checks and installer-only release assets with checksums.

## v0.1.3

Published Pi image, Debian installer and media checksums. The desktop release job failed because a release already existed for the tag. These images predate the unreleased changes above.
