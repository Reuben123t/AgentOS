import {
  FormEvent,
  MouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { io, Socket } from "socket.io-client";
import { QRCodeSVG } from "qrcode.react";

type Member = { id: string; name: string; color: string; role: string };
type Cursor = Member & { x: number; y: number };
type Task = { id: string; title: string; done: boolean };
type Vm = {
  id: string;
  label: string;
  endpoint: string;
  status: string;
  assignedTo?: string;
  room?: string;
  tags: string[];
};
type Agent = {
  id: string;
  label: string;
  provider: "openai-compatible" | "ollama" | "custom";
  model: string;
  enabled: boolean;
  capabilities: string[];
  concurrency: number;
};
type Workspace = {
  id: string;
  label: string;
  description: string;
  color: string;
  createdAt: string;
};
type AuditEvent = {
  id: string;
  at: string;
  actor: string;
  type: string;
  message: string;
};
type Control = {
  vms: Vm[];
  agents: Agent[];
  workspaces: Workspace[];
  audit: AuditEvent[];
  metrics: {
    activeRooms: number;
    connectedMembers: number;
    vmAssigned: number;
    agentsEnabled: number;
  };
};
type Settings = {
  url: string;
  room: string;
  secret: string;
  name: string;
  color: string;
};
type PiStatus = {
  hostname: string;
  load_avg: number[];
  mem_percent: number;
  temp_c: number | null;
  disk_percent: number;
  active_jobs: number;
  uptime_sec: number;
  ips: string[];
};
function origin(value: string) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw Error("Enter a server origin without a path, query or credentials.");
  return url.origin;
}
type PiOsOption = {
  id: string;
  name: string;
  arch: string;
  status: "supported" | "experimental" | "unavailable";
  description: string;
  install: string;
};
const piOsOptions: PiOsOption[] = [
  {
    id: "raspios",
    name: "Raspberry Pi OS 64-bit",
    arch: "ARM64",
    status: "supported",
    description:
      "Best-supported choice for this Pi Node and the current installer.",
    install: "Use the existing Pi-Node flasher or Raspberry Pi Imager.",
  },
  {
    id: "ubuntu",
    name: "Ubuntu Server 24.04 LTS",
    arch: "ARM64",
    status: "supported",
    description:
      "Good for a headless coding/server node; Ubuntu Desktop is heavier on a Pi 4.",
    install:
      "Flash the official Raspberry Pi ARM64 image, then install the Pi Node agent.",
  },
  {
    id: "kali",
    name: "Kali Linux",
    arch: "ARM64",
    status: "supported",
    description: "Security-testing distribution with a Raspberry Pi 4 image.",
    install:
      "Flash the official Raspberry Pi image, then install the Pi Node agent.",
  },
  {
    id: "archlinuxarm",
    name: "Arch Linux ARM",
    arch: "ARM64",
    status: "supported",
    description:
      "Rolling-release Linux for users who want a minimal coding environment.",
    install:
      "Flash an Arch Linux ARM Raspberry Pi image, then install the Pi Node agent.",
  },
  {
    id: "dietpi",
    name: "DietPi",
    arch: "ARM64",
    status: "supported",
    description: "Lightweight Debian-based option for a small, efficient node.",
    install:
      "Flash the official Raspberry Pi image, then install the Pi Node agent.",
  },
  {
    id: "alpine",
    name: "Alpine Linux",
    arch: "ARM64",
    status: "experimental",
    description:
      "Very small Linux image; some Pi Node features may need extra setup.",
    install: "Use an Alpine Raspberry Pi image and run the custom agent setup.",
  },
  {
    id: "omarchy",
    name: "Omarchy",
    arch: "x86_64",
    status: "unavailable",
    description:
      "Omarchy is currently designed for x86-64 PCs, not Raspberry Pi 4 ARM64.",
    install:
      "Run Omarchy on the laptop/server and connect it to the Pi; do not flash it to this Pi.",
  },
  {
    id: "windows",
    name: "Windows",
    arch: "ARM64/x86",
    status: "unavailable",
    description:
      "There is no reliable, supported Windows desktop image for this Raspberry Pi 4 setup.",
    install:
      "Run the AgentOS client on Windows and keep a supported ARM64 Linux OS on the Pi.",
  },
];
const defaultSettings: Settings = {
  url: "http://127.0.0.1:8787",
  room: "my-team",
  secret: "",
  name: "",
  color: "#76e4f7",
};
const loadSettings = (): Settings => {
  try {
    const saved = JSON.parse(
      localStorage.getItem("agentos-settings") || "{}",
    ) as Partial<Settings>;
    if ("secret" in saved) {
      const { secret: _legacySecret, ...withoutSecret } = saved;
      localStorage.setItem("agentos-settings", JSON.stringify(withoutSecret));
    }
    return { ...defaultSettings, ...saved, secret: "" };
  } catch {
    return defaultSettings;
  }
};

export function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [openSettings, setOpenSettings] = useState(true);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [members, setMembers] = useState<Member[]>([]);
  const [cursors, setCursors] = useState<Record<string, Cursor>>({});
  const [brief, setBrief] = useState(
    "# Shared project\n\nStart describing the work here.",
  );
  const [tasks, setTasks] = useState<Task[]>([]);
  const [newTask, setNewTask] = useState("");
  const [aiRequest, setAiRequest] = useState("");
  const [feed, setFeed] = useState<string[]>([]);
  const [pendingRequest, setPendingRequest] = useState("");
  const [piOpen, setPiOpen] = useState(false);
  const [piUrl, setPiUrl] = useState("http://pi-node.local:8080");
  const [piToken, setPiToken] = useState("");
  const [piStatus, setPiStatus] = useState<PiStatus | null>(null);
  const [piMission, setPiMission] = useState<Record<string, unknown> | null>(
    null,
  );
  const [piError, setPiError] = useState("");
  const [piOs, setPiOs] = useState(
    () => localStorage.getItem("agentos-pi-os") || "raspios",
  );
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminToken, setAdminToken] = useState("");
  const [vms, setVms] = useState<Vm[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [control, setControl] = useState<Control | null>(null);
  const [vmDraft, setVmDraft] = useState({
    id: "",
    label: "",
    endpoint: "",
    tags: "gpu, sandbox",
  });
  const [workspaceDraft, setWorkspaceDraft] = useState({
    id: "",
    label: "",
    description: "",
    color: "#76e4f7",
  });
  const [agentDraft, setAgentDraft] = useState<Agent>({
    id: "",
    label: "",
    provider: "ollama",
    model: "",
    enabled: true,
    capabilities: ["code", "review"],
    concurrency: 1,
  });
  const board = useRef<HTMLDivElement>(null);
  useEffect(() => {
    return () => {
      socket?.disconnect();
    };
  }, [socket]);
  const clearAdmin = () => {
    adminEpoch.current++;
    setControl(null);
    setVms([]);
    setAgents([]);
    setAdminToken("");
    setAdminOpen(false);
  };
  const [session, setSession] = useState({ url: "", room: "", name: "" });
  const adminEpoch = useRef(0);
  const api = async (path: string, init: RequestInit = {}) => {
    if (!adminToken || !connected)
      throw Error("Connect and enter the admin token first");
    const response = await fetch(`${session.url}${path}`, {
      ...init,
      redirect: "error",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
        ...(init.headers || {}),
      },
    });
    if (!response.ok)
      throw new Error(
        (await response.json().catch(() => ({ error: response.statusText })))
          .error,
      );
    return response.json();
  };
  const loadAdmin = async () => {
    const epoch = ++adminEpoch.current;
    try {
      const next = await api("/api/v1/mission-control");
      if (epoch !== adminEpoch.current) return;
      setControl(next);
      setVms(next.vms);
      setAgents(next.agents);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Admin request failed");
    }
  };
  const loadPi = async () => {
    try {
      setPiError("");
      const headers = { "X-Pi-Token": piToken };
      const [statusResponse, missionResponse] = await Promise.all([
        fetch(`${origin(piUrl)}/api/status`, { headers, redirect: "error" }),
        fetch(`${origin(piUrl)}/api/agentos/status`, {
          headers,
          redirect: "error",
        }),
      ]);
      if (!statusResponse.ok)
        throw new Error("Pi login token or address is invalid");
      setPiStatus(await statusResponse.json());
      setPiMission(missionResponse.ok ? await missionResponse.json() : null);
    } catch (e) {
      setPiStatus(null);
      setPiMission(null);
      setPiError(e instanceof Error ? e.message : "Unable to contact Pi Node");
    }
  };
  const selectedPiOs =
    piOsOptions.find((option) => option.id === piOs) || piOsOptions[0];
  const choosePiOs = (id: string) => {
    setPiOs(id);
    localStorage.setItem("agentos-pi-os", id);
  };
  const connect = async (event: FormEvent) => {
    event.preventDefault();
    let url: string;
    try {
      url = origin(settings.url);
    } catch {
      setError("Use an HTTP or HTTPS origin without a path or credentials.");
      return;
    }
    const room = settings.room.trim(),
      name = settings.name.trim();
    if (!name || !room) {
      setError("Enter a name and room.");
      return;
    }
    const saved = { room, name, url, color: settings.color };
    localStorage.setItem("agentos-settings", JSON.stringify(saved));
    socket?.removeAllListeners();
    socket?.disconnect();
    clearAdmin();
    setSession({ room, name, url });
    setFeed([]);
    setMembers([]);
    setCursors({});
    setTasks([]);
    setBrief("");
    setNewTask("");
    setAiRequest("");
    setError("");
    setConnected(false);
    const next = io(url, {
      auth: { ...saved, secret: settings.secret },
      transports: ["websocket"],
    });
    next.on("room:error", (msg) => {
      setError(msg);
      setPendingRequest("");
    });
    next.on("connect", () => {
      setConnected(true);
      setError("");
      setOpenSettings(false);
    });
    next.on("connect_error", (e) => {
      setConnected(false);
      setError(e.message);
    });
    next.on("disconnect", () => {
      setConnected(false);
      setPendingRequest("");
      setMembers([]);
      setCursors({});
      clearAdmin();
    });
    next.on("presence", (people: Member[]) => {
      setMembers(people);
      setCursors((old) =>
        Object.fromEntries(
          people.filter((p) => old[p.id]).map((p) => [p.id, old[p.id]]),
        ),
      );
    });
    next.on("room:state", (s) => {
      setBrief(s.brief);
      setTasks(s.tasks);
    });
    next.on("brief:update", setBrief);
    next.on("tasks:update", setTasks);
    next.on("cursor", (cursor: Cursor) =>
      setCursors((old) => ({ ...old, [cursor.id]: cursor })),
    );
    next.on("ai:request", (request) => {
      if (
        request.senderId === next.id ||
        (!request.senderId && request.from === name)
      ) {
        setPendingRequest("");
      }
      setFeed((old) =>
        [`${request.from}: ${request.request}`, ...old].slice(0, 6),
      );
    });
    setSocket(next);
  };
  const updateBrief = (value: string) => {
    setBrief(value);
    socket?.emit("brief:update", value);
  };
  const updateTasks = (next: Task[]) => {
    setTasks(next);
    socket?.emit("tasks:update", next);
  };
  const addTask = (event: FormEvent) => {
    event.preventDefault();
    const title = newTask.trim();
    if (title && tasks.length < 200) {
      updateTasks([...tasks, { id: crypto.randomUUID(), title, done: false }]);
      setNewTask("");
    }
  };
  const requestAi = (event: FormEvent) => {
    event.preventDefault();
    const request = aiRequest.trim();
    if (request && connected && !pendingRequest) {
      setPendingRequest(request);
      socket?.emit("ai:request", request);
      setAiRequest("");
    }
  };
  const addVm = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api("/api/v1/vms", {
        method: "POST",
        body: JSON.stringify({
          ...vmDraft,
          tags: vmDraft.tags
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean),
        }),
      });
      setVmDraft({ id: "", label: "", endpoint: "", tags: "gpu, sandbox" });
      await loadAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to add VM");
    }
  };
  const assignVm = async (id: string, assignedTo: string) => {
    try {
      await api(`/api/v1/vms/${id}/assign`, {
        method: "POST",
        body: JSON.stringify({ assignedTo, room: session.room }),
      });
      await loadAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to assign VM");
    }
  };
  const createWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api("/api/v1/workspaces", {
        method: "POST",
        body: JSON.stringify(workspaceDraft),
      });
      setWorkspaceDraft({
        id: "",
        label: "",
        description: "",
        color: "#76e4f7",
      });
      await loadAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to create workspace");
    }
  };
  const releaseVm = async (id: string) => {
    try {
      await api("/api/v1/vms/" + id + "/release", { method: "POST" });
      await loadAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Release failed");
    }
  };
  const vmAction = async (id: string, action: string) => {
    try {
      await api(`/api/v1/vms/${id}/action`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      await loadAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update VM");
    }
  };
  const saveAgent = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api("/api/v1/agents", {
        method: "PUT",
        body: JSON.stringify([
          ...agents.filter((a) => a.id !== agentDraft.id),
          agentDraft,
        ]),
      });
      setAgentDraft({
        id: "",
        label: "",
        provider: "ollama",
        model: "",
        enabled: true,
        capabilities: ["code", "review"],
        concurrency: 1,
      });
      await loadAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save agent");
    }
  };
  const trackCursor = (event: MouseEvent<HTMLDivElement>) => {
    const rect = board.current?.getBoundingClientRect();
    if (rect)
      socket?.emit("cursor", {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
  };
  const online = useMemo(
    () => members.filter((member) => member.role !== "ai").length,
    [members],
  );
  return (
    <main>
      <header>
        <div>
          <strong>AgentOS</strong>
          <span> / {connected ? session.room : "Workspace"}</span>
        </div>
        <div className={connected ? "status online" : "status"}>
          {connected ? `${online}/4 connected` : "offline"}
        </div>
        <button onClick={() => setPiOpen(true)}>Pi Node</button>
        <button
          disabled={!connected}
          onClick={() => (adminOpen ? clearAdmin() : setAdminOpen(true))}
        >
          Admin
        </button>
        <button
          onClick={() => {
            clearAdmin();
            setOpenSettings(true);
          }}
        >
          Server
        </button>
      </header>
      {piOpen && (
        <section className="modal">
          <div className="pi-console">
            <h2>Pi Node Console</h2>
            <p className="muted">
              Direct native connection from this Windows/Linux/Omarchy app. The
              Pi token stays only in this app session.
            </p>
            <label>
              Pi Node URL
              <input
                value={piUrl}
                onChange={(e) => {
                  setPiToken("");
                  setPiUrl(e.target.value);
                }}
                placeholder="http://pi-node.local:8080"
              />
            </label>
            <label>
              Pi API token
              <input
                type="password"
                value={piToken}
                onChange={(e) => setPiToken(e.target.value)}
                placeholder="Pi Node token"
              />
            </label>
            <div className="inline">
              <button onClick={loadPi}>Connect / Refresh</button>
              <button
                className="secondary"
                onClick={() => {
                  setPiOpen(false);
                  setPiToken("");
                  setPiStatus(null);
                  setPiMission(null);
                }}
              >
                Close
              </button>
            </div>
            {piError && <p className="error">{piError}</p>}
            <div className="os-picker">
              <div>
                <h3>Operating system for this Pi</h3>
                <p className="muted">
                  Choose the OS target for the next physical reflash. Selecting
                  it does not erase the Pi.
                </p>
              </div>
              <select
                aria-label="Operating system for this Pi"
                value={piOs}
                onChange={(e) => choosePiOs(e.target.value)}
              >
                {piOsOptions.map((option) => (
                  <option
                    key={option.id}
                    value={option.id}
                    disabled={option.status === "unavailable"}
                  >
                    {option.name} · {option.arch}
                    {option.status === "unavailable"
                      ? " · unavailable on Pi 4"
                      : ""}
                  </option>
                ))}
              </select>
              <div className={`os-selection ${selectedPiOs.status}`}>
                <div>
                  <b>{selectedPiOs.name}</b>
                  <span className="os-badge">{selectedPiOs.status}</span>
                </div>
                <small>{selectedPiOs.description}</small>
                <small>
                  <b>Next step:</b> {selectedPiOs.install}
                </small>
              </div>
              <p className="muted os-note">
                The current app can select and remember this target. Flashing is
                a separate privileged action on the computer that has the SD/USB
                drive; it must be confirmed before it can replace the Pi’s
                current OS.
              </p>
            </div>
            {piStatus && (
              <>
                <div className="metrics">
                  <div>
                    <b>{piStatus.load_avg?.[0] ?? "–"}</b>
                    <small>CPU load</small>
                  </div>
                  <div>
                    <b>{piStatus.mem_percent}%</b>
                    <small>RAM</small>
                  </div>
                  <div>
                    <b>{piStatus.temp_c ?? "–"}°C</b>
                    <small>temperature</small>
                  </div>
                  <div>
                    <b>{piStatus.active_jobs}</b>
                    <small>active jobs</small>
                  </div>
                </div>
                <div className="pi-detail">
                  <b>{piStatus.hostname}</b>
                  <small>
                    {piStatus.ips?.join(" · ") || "No network address"} · disk{" "}
                    {piStatus.disk_percent}% · up{" "}
                    {Math.floor(piStatus.uptime_sec / 3600)}h
                  </small>
                </div>
                {piMission && (
                  <div className="pi-detail">
                    <b>AgentOS bridge</b>
                    <small>
                      {String(piMission.configured) === "true"
                        ? String(piMission.online) === "true"
                          ? "Online"
                          : "Configured but offline"
                        : "Not configured on Pi yet"}
                    </small>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}
      {openSettings && (
        <section className="modal">
          <div className="settings-shell">
            <form onSubmit={connect}>
              <h2>Join a room</h2>
              <p className="muted">
                Use the address and shared secret from your host. For a local
                demo, copy ROOM_SECRET from .env.
              </p>
              <label>
                Server URL
                <input
                  required
                  value={settings.url}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      url: e.target.value,
                      secret: "",
                    })
                  }
                />
              </label>
              <label>
                Room
                <input
                  required
                  maxLength={64}
                  value={settings.room}
                  onChange={(e) =>
                    setSettings({ ...settings, room: e.target.value })
                  }
                />
              </label>
              <label>
                Room secret
                <input
                  required
                  type="password"
                  value={settings.secret}
                  onChange={(e) =>
                    setSettings({ ...settings, secret: e.target.value })
                  }
                />
              </label>
              <label>
                Your display name
                <input
                  required
                  maxLength={40}
                  value={settings.name}
                  onChange={(e) =>
                    setSettings({ ...settings, name: e.target.value })
                  }
                />
              </label>
              <label>
                Pointer color
                <input
                  type="color"
                  value={settings.color}
                  onChange={(e) =>
                    setSettings({ ...settings, color: e.target.value })
                  }
                />
              </label>
              {error && <p className="error">{error}</p>}
              <button type="submit">Connect to AgentOS</button>
              {connected && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSettings({ ...settings, ...session, secret: "" });
                    setOpenSettings(false);
                  }}
                >
                  Cancel
                </button>
              )}
            </form>
            <aside className="onboarding">
              <h3>Setting up a Pi?</h3>
              <p>
                Connect to the device hotspot or use Ethernet. The setup
                password and Wi-Fi key are on the device, not in this code.
              </p>
              <div className="qr-card">
                <QRCodeSVG value="http://10.42.0.1:8787/setup" size={156} />
                <b>Hotspot setup</b>
                <small>http://10.42.0.1:8787/setup</small>
              </div>
              <small>No Pi required for collaboration.</small>
            </aside>
          </div>
        </section>
      )}
      <div className="layout" ref={board} onMouseMove={trackCursor}>
        {Object.values(cursors).map((c) => (
          <div
            className="cursor"
            key={c.id}
            style={{ left: c.x, top: c.y, color: c.color }}
          >
            <i>➤</i>
            <b>{c.name}</b>
          </div>
        ))}
        <aside>
          <h3>People · {online}/4</h3>
          {members.map((member) => (
            <p key={member.id}>
              <i className="dot" style={{ background: member.color }} />
              {member.name}
              <small>{member.role}</small>
            </p>
          ))}
          <hr />
          <h3>Request feed</h3>
          {pendingRequest && (
            <p className="feed" aria-live="polite">
              Sending: {pendingRequest}
            </p>
          )}
          {feed.length
            ? feed.map((entry, i) => (
                <p className="feed" key={i}>
                  {entry}
                </p>
              ))
            : !pendingRequest && (
                <p className="muted">Room requests will appear here.</p>
              )}
        </aside>
        <section className="workspace">
          {error && !openSettings && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {adminOpen && (
            <div className="panel admin">
              <h2>Server administration</h2>
              <div className="inline">
                <input
                  type="password"
                  value={adminToken}
                  onChange={(e) => {
                    adminEpoch.current++;
                    setAdminToken(e.target.value);
                    setControl(null);
                    setAgents([]);
                    setVms([]);
                  }}
                  placeholder="Admin token (kept only in memory)"
                />
                <button onClick={loadAdmin}>Load</button>
              </div>
              {control && (
                <>
                  <div className="metrics">
                    <div>
                      <b>{control.metrics.activeRooms}</b>
                      <small>active rooms</small>
                    </div>
                    <div>
                      <b>{control.metrics.connectedMembers}</b>
                      <small>connected people</small>
                    </div>
                    <div>
                      <b>{control.metrics.vmAssigned}</b>
                      <small>VMs assigned</small>
                    </div>
                    <div>
                      <b>{control.metrics.agentsEnabled}</b>
                      <small>agents enabled</small>
                    </div>
                  </div>
                  <div className="admin-grid">
                    <form onSubmit={createWorkspace}>
                      <h3>Create workspace</h3>
                      <input
                        required
                        placeholder="Workspace id"
                        value={workspaceDraft.id}
                        onChange={(e) =>
                          setWorkspaceDraft({
                            ...workspaceDraft,
                            id: e.target.value,
                          })
                        }
                      />
                      <input
                        required
                        placeholder="Label"
                        value={workspaceDraft.label}
                        onChange={(e) =>
                          setWorkspaceDraft({
                            ...workspaceDraft,
                            label: e.target.value,
                          })
                        }
                      />
                      <input
                        placeholder="Description"
                        value={workspaceDraft.description}
                        onChange={(e) =>
                          setWorkspaceDraft({
                            ...workspaceDraft,
                            description: e.target.value,
                          })
                        }
                      />
                      <input
                        type="color"
                        value={workspaceDraft.color}
                        onChange={(e) =>
                          setWorkspaceDraft({
                            ...workspaceDraft,
                            color: e.target.value,
                          })
                        }
                      />
                      <button>Create workspace</button>
                    </form>
                    <form onSubmit={addVm}>
                      <h3>Register VM</h3>
                      <input
                        required
                        placeholder="VM id (e.g. team-vm-1)"
                        value={vmDraft.id}
                        onChange={(e) =>
                          setVmDraft({ ...vmDraft, id: e.target.value })
                        }
                      />
                      <input
                        required
                        placeholder="Label"
                        value={vmDraft.label}
                        onChange={(e) =>
                          setVmDraft({ ...vmDraft, label: e.target.value })
                        }
                      />
                      <input
                        required
                        placeholder="Connection endpoint / inventory reference"
                        value={vmDraft.endpoint}
                        onChange={(e) =>
                          setVmDraft({ ...vmDraft, endpoint: e.target.value })
                        }
                      />
                      <input
                        placeholder="Tags, comma separated"
                        value={vmDraft.tags}
                        onChange={(e) =>
                          setVmDraft({ ...vmDraft, tags: e.target.value })
                        }
                      />
                      <button>Add VM</button>
                    </form>
                    <form onSubmit={saveAgent}>
                      <h3>AI agent configuration</h3>
                      <input
                        required
                        placeholder="Agent id"
                        value={agentDraft.id}
                        onChange={(e) =>
                          setAgentDraft({ ...agentDraft, id: e.target.value })
                        }
                      />
                      <input
                        required
                        placeholder="Label"
                        value={agentDraft.label}
                        onChange={(e) =>
                          setAgentDraft({
                            ...agentDraft,
                            label: e.target.value,
                          })
                        }
                      />
                      <select
                        value={agentDraft.provider}
                        onChange={(e) =>
                          setAgentDraft({
                            ...agentDraft,
                            provider: e.target.value as Agent["provider"],
                          })
                        }
                      >
                        <option value="ollama">Ollama</option>
                        <option value="openai-compatible">
                          OpenAI-compatible
                        </option>
                        <option value="custom">Custom bridge</option>
                      </select>
                      <input
                        required
                        placeholder="Model"
                        value={agentDraft.model}
                        onChange={(e) =>
                          setAgentDraft({
                            ...agentDraft,
                            model: e.target.value,
                          })
                        }
                      />
                      <input
                        placeholder="Capabilities, comma separated"
                        value={agentDraft.capabilities.join(", ")}
                        onChange={(e) =>
                          setAgentDraft({
                            ...agentDraft,
                            capabilities: e.target.value
                              .split(",")
                              .map((item) => item.trim())
                              .filter(Boolean),
                          })
                        }
                      />
                      <input
                        type="number"
                        min="1"
                        max="16"
                        value={agentDraft.concurrency}
                        onChange={(e) =>
                          setAgentDraft({
                            ...agentDraft,
                            concurrency: Number(e.target.value),
                          })
                        }
                      />
                      <button>Save agent</button>
                    </form>
                  </div>
                  <div className="control-columns">
                    <div>
                      <h3>VM fleet</h3>
                      {vms.map((vm) => (
                        <p className="vm" key={vm.id}>
                          <span>
                            <b>{vm.label}</b>
                            <small>
                              {vm.status} · {vm.assignedTo || "unassigned"} ·{" "}
                              {vm.tags?.join(", ")}
                            </small>
                          </span>
                          {vm.assignedTo ? (
                            <button onClick={() => releaseVm(vm.id)}>
                              Release
                            </button>
                          ) : (
                            <button
                              onClick={() =>
                                vmAction(
                                  vm.id,
                                  vm.status === "offline" ? "ready" : "offline",
                                )
                              }
                            >
                              {vm.status === "offline" ? "Ready" : "Offline"}
                            </button>
                          )}
                          {vm.status === "available" && (
                            <button
                              onClick={() => assignVm(vm.id, session.name)}
                            >
                              Assign me
                            </button>
                          )}
                        </p>
                      ))}
                    </div>
                    <div>
                      <h3>Agent fleet</h3>
                      {agents.map((agent) => (
                        <p className="vm" key={agent.id}>
                          <span>
                            <b>{agent.label}</b>
                            <small>
                              {agent.provider} · {agent.model} ·{" "}
                              {agent.concurrency} slots
                            </small>
                          </span>
                        </p>
                      ))}
                      <h3>Workspaces</h3>
                      {control?.workspaces.map((workspace) => (
                        <p className="vm" key={workspace.id}>
                          <i
                            className="dot"
                            style={{ background: workspace.color }}
                          />
                          <span>
                            <b>{workspace.label}</b>
                            <small>
                              {workspace.description || workspace.id}
                            </small>
                          </span>
                        </p>
                      ))}
                    </div>
                  </div>
                  <h3>Audit timeline</h3>
                  <div className="timeline">
                    {control?.audit.slice(0, 8).map((event) => (
                      <p key={event.id}>
                        <small>
                          {new Date(event.at).toLocaleTimeString()} ·{" "}
                          {event.actor}
                        </small>
                        <b>{event.type}</b>
                        <span>{event.message}</span>
                      </p>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
          <div className="panel brief">
            <h2>Project brief</h2>
            <textarea
              disabled={!connected}
              maxLength={20000}
              aria-label="Shared project brief"
              value={brief}
              onChange={(e) => updateBrief(e.target.value)}
            />
          </div>
          <div className="panel">
            <h2>Team tasks</h2>
            <form onSubmit={addTask} className="inline">
              <input
                value={newTask}
                maxLength={300}
                onChange={(e) => setNewTask(e.target.value)}
                placeholder="Add a shared task"
              />
              <button disabled={!connected || tasks.length >= 200}>Add</button>
            </form>
            <ul>
              {tasks.map((task) => (
                <li key={task.id}>
                  <input
                    type="checkbox"
                    disabled={!connected}
                    checked={task.done}
                    onChange={() =>
                      updateTasks(
                        tasks.map((item) =>
                          item.id === task.id
                            ? { ...item, done: !item.done }
                            : item,
                        ),
                      )
                    }
                  />
                  <span className={task.done ? "done" : ""}>{task.title}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="panel">
            <h2>AI work request</h2>
            <p className="muted">
              Visible to the room; execution needs a separately approved agent
              bridge.
            </p>
            <form onSubmit={requestAi}>
              <textarea
                value={aiRequest}
                maxLength={3000}
                onChange={(e) => setAiRequest(e.target.value)}
                placeholder="Example: review the auth flow and propose tests"
              />
              <button disabled={!connected || !!pendingRequest}>
                Send request
              </button>
            </form>
          </div>
        </section>
      </div>
    </main>
  );
}
