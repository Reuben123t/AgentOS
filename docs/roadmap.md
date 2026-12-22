# Release roadmap

These are acceptance criteria, not shipped features or promised dates.

## Next preview · a reproducible first session

- Fresh clone on Node 22 and 24 passes CI. A newcomer joins two clients using only the README.
- Linux and Windows installers run on clean machines. Both show the same version as the release. A reconnect does not duplicate requests or leave stale pointers.
- Owner approves an open-source license and enables a private security reporting channel. Record third-party notices before shipping media.
- Test Pi 4 boot with Ethernet, hotspot fallback, package failure and power-cycle recovery. Record board revision, base image checksum, duration and which steps needed a console.

## After the preview · reduce coordination mistakes

- Simulate concurrent task edits and design conflict detection before adding durable rooms.
- Separate user identity from display names. Require explicit invitations before considering multiple independent teams on a server.
- Prototype an optional agent bridge only after documenting the approval screen, data leaving the host, cancellation and audit trail. An unapproved request must never execute.

## How to measure progress

Link reproducible issues to fixes, release notes and a follow-up from the reporter. Count independent installation reports separately from maintainer tests. Ask permission before quoting people. Do not add telemetry to get adoption numbers.
