# AgentOS

AgentOS is a Windows desktop coding workspace built with Tauri 2, React, and Rust. It can ask a selected model for a code-change proposal, show a diff, and apply changes only after explicit review and approval. It also includes a separate Companion chat, MCP server controls, WSL package inventory, a read-only file browser, a user-controlled host terminal, and in-app appearance presets.

## Requirements

- Windows, Git for Windows on `PATH`, Node.js with npm, and Rust stable with the MSVC toolchain.
- Visual Studio C++ Build Tools and a Windows SDK.
- Microsoft Edge WebView2 Runtime.

Install Rust with [rustup](https://rustup.rs/) and select the stable MSVC toolchain. See the [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/) for platform setup.

## Setup

From the workspace root, in PowerShell:

```powershell
npm ci
npm run tauri dev
```

Build the desktop app with:

```powershell
npm run tauri build
```

The release executable is expected at `src-tauri/target/release/agentos.exe`. A frontend-only build (`npm run build`) does not provide the Tauri desktop APIs.

## Providers and credentials

Connections currently lists these providers, with one fixed model per provider:

| Provider | Model | Key required |
| --- | --- | --- |
| OpenAI | `gpt-4o-mini` | Yes |
| Anthropic | `claude-3-5-haiku-latest` | Yes |
| Gemini | `gemini-2.0-flash` | Yes |
| xAI | `grok-2-latest` | Yes |
| OpenRouter | `openai/gpt-4o-mini` | Yes |
| Ollama | `qwen2.5-coder:7b` | No |

Save provider API keys and an optional GitHub token in **Connections**. The desktop backend stores credentials in Windows Credential Manager; the app shows configured status, not saved values. GitHub access is used to fetch an issue URL supplied for a task. Devin is not supported as a separate provider/service.

The catalog reports supported providers, models, and key configuration; it does not test whether a key works or whether a service is reachable. Ollama uses its local API at `127.0.0.1:11434`; its catalog entry does not check that Ollama is running or that the listed model is installed. Provider requests are implemented, but live API integration has not been smoke-tested as part of this documentation update.

## Agent task workflow

1. In **Agent**, choose a repository, select a provider/model, enter an instruction, and list 1–50 repository-relative files. The files must be tracked regular text files, match the committed base, and stay within the app's per-file and combined size limits. Secret-like paths, ignored files, binary files, submodules, and unsupported Git layouts are rejected.
2. Optionally preview a GitHub issue. Review the task data-sharing notice and explicitly acknowledge it before starting.
3. On **Start task**, the instruction, selected file contents, and any fetched issue text are sent to the selected provider. The credential is used for provider authentication, not included as task content. The model returns a constrained proposal; it cannot invoke tools or run shell commands.
4. Review and separately approve applying the proposal to the sparse temporary worktree. Review the diff and optionally run the sole check, `git diff --cached --check` (Git's whitespace/error check, not a correctness or security test).
5. Separately approve applying the reviewed patch to the original repository. The original repository must be clean and still have the task's base commit. Changes are applied unstaged; AgentOS does not commit, merge, or push.

The task state is held in memory. Its temporary directory and worktree are retained on disk. Worktrees are not OS sandboxes: processes running as the same Windows user can still race against files or repository state. AgentOS does not run project hooks, scripts, arbitrary model commands, or tests as part of this workflow. The Git backend supports standard SHA-1 repositories with a committed `HEAD`; linked worktrees and repositories containing submodules are unsupported.

## Other workspace panels

- **Workspace and activity:** Shows the current task, diff, and timestamped backend milestone events. Activity is not model chain-of-thought, a prompt transcript, or a shell-output stream.
- **Companion:** A separate chat with its own provider/model choice. Conversation history is session-only and is sent to the selected provider only when you press **Send**. An optional checkbox can include the current task instruction and proposal summary; it is off by default. No files, diff, tools, or shell access are provided.
- **Extensions (MCP):** Add a local server using an absolute executable path and arguments, and confirm that you trust it. Configuration exists in memory only and is cleared when the app closes. Connecting launches the executable as your Windows account, with that account's local access; an MCP server is not sandboxed. Each tool call requires its own explicit approval. The curated catalog is informational only; it does not download or install servers.
- **Linux Apps (WSL):** Reads distribution and supported package inventory information. Confirming an install or removal runs it against the selected real WSL distribution as that distribution's current user; it can change the distro and may need privileges. The backend also supports a package update action, but the current screen exposes install and remove controls only. Package actions are not arbitrary AI commands.
- **File browser and host terminal:** The file browser is read-only and can open items in Windows Explorer. The terminal offers manually controlled PowerShell or WSL sessions on the host, outside task worktrees. Commands you type run with your normal account access; the agent cannot use the terminal. Terminal output is not saved.
- **Appearance:** Forest, Midnight, and Paper change AgentOS's in-app colors only. Wallpaper and Windows settings are not changed.
