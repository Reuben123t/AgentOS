# AgentOS launch kit

## Repository description

Self-hosted collaboration for up to four people. Live pointers, a shared brief, team tasks and an AI request feed in a Windows/Linux desktop app.

**Suggested topics:** `self-hosted`, `collaboration`, `tauri`, `socket-io`, `react`, `typescript`, `raspberry-pi`

## Preview announcement

> Can three people run a release review from one laptop? I built AgentOS to try it. Open a room, point to the part of the plan that needs work, and check off tests together. The AI request feed lets everyone read the proposed task before anyone takes it to a model. No API key required.
>
> I'm looking for people to try the two-tab demo and tell me where they get stuck. If you have a Windows and Linux machine, I'd especially like to hear what happens when one reconnects.
>
> https://github.com/Reuben123t/AgentOS

Use the [real client screenshot](workspace.png) with the preview. Publish this copy only after the quickstart changes are live. Do not imply automatic AI execution, certified hardware support, an OpenAI affiliation or license terms not yet granted.

## 45-second demo

- **0–10 s:** Start in two connected clients with different colors. “One server, two people, one release checklist.”
- **10–25 s:** Point at a line of the brief. Add a task in one window and complete it in the other.
- **25–35 s:** Send “Draft a rollback checklist.” Show the shared request, explaining that no model is called.
- **35–45 s:** Close one client and show the pointer disappear. End on the two-tab quickstart. Never record credentials or real infrastructure details.

## Codex for Open Source · application preparation

The [official program](https://openai.com/form/codex-for-oss/) considers project usage, ecosystem importance and ongoing maintenance. A polished README is not evidence of adoption. Before applying, confirm the license, link a tested release, provide examples of reviewed changes and issue triage, and add genuine reports from independent users. Don't treat downloads as unique users.

**Draft for the maintainer to adapt after publication:**

> I maintain AgentOS, a self-hosted collaboration workspace for small teams running release reviews and hardware labs. I maintain a React/Tauri client, a Socket.IO server and experimental Raspberry Pi provisioning. A single release touches browser behavior, native packaging, Linux services and device setup. I want to use Codex to reproduce cross-client regressions, turn reports into integration tests, review changes to authentication and provisioning, and reconcile release assets against the tested commit. Human maintainers will review patches and retain publishing authority.

Add specific links and measured results, not projections. A useful example is the [v0.1.3 release failure](https://github.com/Reuben123t/AgentOS/actions/runs/51079899343) paired with a **successful subsequent release run**, once available. Track time from a reproducible bug report to a regression test, flaky runs and release failures. Never submit private device data or credentials.
