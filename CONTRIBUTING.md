# Contributing to AgentOS

**Start with a field report.** The most useful result is a small, reproducible difference between what two clients saw. Until the owner adopts a license, please discuss proposed code contributions before submitting them. Do not submit material you cannot share.

## Reproduce locally

Follow the [quickstart](README.md#try-it-locally). Use invented room names and dummy data. For a report, include the commit or release, OS, Node version, browser or Tauri version, actions in order, and expected versus actual results. Never attach an environment file, raw device logs or an unredacted screenshot. [Report security concerns privately](SECURITY.md).

## Development loop

```sh
npm ci
npm run verify
npx playwright install chromium --only-shell
npm run test:ui
```

The server tests create temporary directories, use ephemeral loopback ports and don't run package installers on a Pi. Close any local Vite process on port 1420 before the browser test. The UI test runs three Chromium contexts and submits a plan to a disposable server with no provisioning service. To intentionally refresh the README screenshot on Linux, run `CAPTURE_README=1 npm run test:ui` and inspect the result.

- Client interactions: [apps/desktop](apps/desktop/README.md). Check keyboard focus and window widths down to 800 px.
- Room or API changes: [services/collab-server](services/collab-server/README.md). Include a test for failure as well as success. Preserve the existing inventory format or document migration and rollback.
- Provisioning: [install-media](install-media/README.md). Use disposable media. Record observed hardware results separately from shell syntax checks.

## Review expectations

Keep each change focused. Explain the user-visible problem, test evidence, remaining limitations and rollback. Never turn a failed test into a skip to get a green build. Update relevant examples and docs. Don't add automatic command execution, analytics or network calls without an explicit design discussion.

Be constructive and specific. Critique behavior and code, not people. Do not publish private identifying information. Raise conduct concerns privately via the maintainer's GitHub profile.
