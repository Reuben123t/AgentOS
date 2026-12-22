import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
dotenv.config({
  path: [fileURLToPath(new URL("../../../.env", import.meta.url)), ".env"],
});
import cors from "cors";
import express, { Request, Response } from "express";
import { createServer } from "node:http";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { networkInterfaces } from "node:os";

import { Server, Socket } from "socket.io";
import { setupPortal } from "./setup-portal.js";

const MAX_MEMBERS = 4;
type Task = {
  id: string;
  title: string;
  done: boolean;
  assignee?: string;
  priority?: "low" | "normal" | "high";
};
type RoomState = { brief: string; tasks: Task[]; workspaceId?: string };
type Member = {
  id: string;
  name: string;
  color: string;
  role: "owner" | "editor" | "viewer" | "ai";
};
type VmStatus =
  | "available"
  | "assigned"
  | "starting"
  | "stopping"
  | "offline"
  | "maintenance";
type Vm = {
  id: string;
  label: string;
  endpoint: string;
  status: VmStatus;
  assignedTo?: string;
  room?: string;
  workspaceId?: string;
  tags: string[];
  lastActionAt: string;
};
type AgentConfig = {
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
  target?: string;
};
type ServerConfig = {
  vms: Vm[];
  agents: AgentConfig[];
  workspaces: Workspace[];
  audit: AuditEvent[];
};

const validText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const dataDir = process.env.DATA_DIR || "./data";
const configPath = join(dataDir, "agentos.json");
const emptyConfig = (): ServerConfig => ({
  vms: [],
  agents: [],
  workspaces: [],
  audit: [],
});
function writeJson(path: string, value: unknown) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const tmp = path + "." + id() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw e;
  }
}
function loadConfig(): ServerConfig {
  if (!existsSync(configPath)) return emptyConfig();
  const loaded = JSON.parse(readFileSync(configPath, "utf8"));
  if (!loaded || typeof loaded !== "object" || Array.isArray(loaded))
    throw Error("Invalid agentos.json");
  const data = { ...emptyConfig(), ...loaded };
  for (const key of Object.keys(emptyConfig()))
    if (!Array.isArray(data[key])) throw Error("Invalid agentos.json: " + key);
  return data;
}
let config = loadConfig();
let lastSaved = structuredClone(config);
function saveConfig() {
  try {
    writeJson(configPath, config);
    lastSaved = structuredClone(config);
  } catch (e) {
    config = structuredClone(lastSaved);
    throw e;
  }
}
const roomSecret = process.env.ROOM_SECRET;
const credentials = [
  roomSecret,
  process.env.ADMIN_TOKEN,
  process.env.SETUP_PASSWORD,
].filter(Boolean) as string[];
if (
  !roomSecret ||
  new Set(credentials).size !== credentials.length ||
  credentials.some(
    (v) => v.trim() !== v || v.length < 16 || v.startsWith("replace-with-"),
  )
)
  throw Error(
    "Set ROOM_SECRET and use distinct credentials of at least 16 characters. See .env.example.",
  );
const record = (
  actor: string,
  type: string,
  message: string,
  target?: string,
) => {
  config.audit = [
    { id: id(), at: now(), actor, type, message, target },
    ...config.audit,
  ].slice(0, 500);
  saveConfig();
};
const adminToken = process.env.ADMIN_TOKEN;
const setupPassword = process.env.SETUP_PASSWORD;
const deviceId = process.env.DEVICE_ID || "unregistered-device";
const publicUrl = process.env.PUBLIC_URL?.replace(/\/$/, "");
const localIps = () =>
  Object.values(networkInterfaces()).flatMap((items) =>
    (items ?? [])
      .filter((item) => !item.internal && item.family === "IPv4")
      .map((item) => item.address),
  );
const actor = (req: Request) =>
  req.header("x-agentos-actor")?.slice(0, 80) || "administrator";
const isAdmin = (req: Request) =>
  Boolean(adminToken) && req.header("authorization") === `Bearer ${adminToken}`;
const requireAdmin = (req: Request, res: Response): boolean => {
  if (!adminToken) {
    res.status(503).json({ error: "ADMIN_TOKEN is not configured" });
    return false;
  }
  if (!isAdmin(req)) {
    res.status(401).json({ error: "Admin token required" });
    return false;
  }
  return true;
};
const requireSetup = (req: Request, res: Response): boolean => {
  if (!setupPassword) {
    res.status(503).json({ error: "SETUP_PASSWORD is not configured" });
    return false;
  }
  if (req.header("x-agentos-setup-password") !== setupPassword) {
    res.status(401).json({ error: "Device setup password required" });
    return false;
  }
  return true;
};
const setupOs = ["omarchy", "kali", "ubuntu"] as const;
const setupAgents = [
  "ollama",
  "aider",
  "nodejs",
  "python",
  "git",
  "build-essential",
] as const;
const setupConfigPath = join(dataDir, "setup.json");
const setupEnabled = Boolean(
  setupPassword && process.env.SETUP_ENABLED === "1",
);
const readPlan = () =>
  existsSync(setupConfigPath)
    ? JSON.parse(readFileSync(setupConfigPath, "utf8"))
    : null;
const setupTargets =
  process.arch === "x64"
    ? [
        {
          id: "omarchy",
          label: "Omarchy",
          arch: "x86_64",
          supported: true,
          description: "AgentOS desktop/server base for x86-64 PCs.",
        },
        {
          id: "kali",
          label: "Kali Linux",
          arch: "x86_64",
          supported: true,
          description: "Security-focused Linux with AgentOS tools.",
        },
        {
          id: "ubuntu",
          label: "Ubuntu",
          arch: "x86_64",
          supported: true,
          description: "General-purpose Linux base for AgentOS.",
        },
      ]
    : [
        {
          id: "ubuntu",
          label: "Ubuntu",
          arch: "ARM64",
          supported: true,
          description: "General-purpose Linux base for this ARM64 device.",
        },
        {
          id: "kali",
          label: "Kali Linux",
          arch: "ARM64",
          supported: true,
          description: "Security-focused Linux with AgentOS tools.",
        },
        {
          id: "omarchy",
          label: "Omarchy",
          arch: "x86_64",
          supported: false,
          description:
            "Omarchy currently requires an x86-64 PC, not this ARM64 device.",
        },
      ];
const setupAgentInfo = [
  {
    id: "ollama",
    label: "Ollama model",
    description:
      "Requires preinstalled Ollama. Pulls qwen2.5-coder:1.5b (large download).",
    default: false,
  },
  {
    id: "aider",
    label: "Aider coding agent",
    description: "Install the CLI; model configuration is separate.",
    default: false,
  },
  {
    id: "nodejs",
    label: "Node.js",
    description: "JavaScript and TypeScript development.",
    default: true,
  },
  {
    id: "python",
    label: "Python",
    description: "Python, venv, pip, and build support.",
    default: true,
  },
  {
    id: "git",
    label: "Git + SSH",
    description: "Source control and repository access.",
    default: true,
  },
  {
    id: "build-essential",
    label: "Build tools",
    description: "Compilers, CMake, ripgrep, jq, and utilities.",
    default: true,
  },
];

const expiry = new Map<string, NodeJS.Timeout>();
const rooms = new Map<string, RoomState>();
const members = new Map<string, Map<string, Member>>();
const origins = process.env.CORS_ORIGIN?.split(",").map((x) => x.trim()) || [
  "http://localhost:1420",
  "http://127.0.0.1:1420",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
];
const app = express();
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.set({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  });
  next();
});
app.use(cors({ origin: origins }));
app.use(express.json({ limit: "64kb" }));
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: origins },
  allowRequest: (req, done) =>
    done(null, !req.headers.origin || origins.includes(req.headers.origin)),
  maxHttpBufferSize: 512 * 1024,
  serveClient: false,
});
const missionControl = () => ({
  vms: config.vms,
  agents: config.agents,
  workspaces: config.workspaces,
  audit: config.audit.slice(0, 50),
  metrics: {
    activeRooms: members.size,
    connectedMembers: [...members.values()].reduce(
      (n, list) => n + list.size,
      0,
    ),
    vmAssigned: config.vms.filter((vm) => vm.status === "assigned").length,
    agentsEnabled: config.agents.filter((agent) => agent.enabled).length,
  },
});
app.get("/health", (_req, res) =>
  res.json({
    ok: true,
    server: "AgentOS",
    publicUrl: publicUrl || null,
    maxMembers: MAX_MEMBERS,
  }),
);
app.get("/api/onboarding", (_req, res) =>
  res.json({ publicUrl: publicUrl || null, setupEnabled }),
);
app.use(["/setup", "/api/setup"], (_req, res, next) => {
  if (!setupEnabled) return res.sendStatus(404);
  next();
});
app.get("/setup", (_req, res) => {
  res.type("html").send(setupPortal);
});
app.get("/api/setup/status", (req, res) => {
  if (!requireSetup(req, res)) return;
  const setup = readPlan();
  const host = process.env.ONBOARDING_HOST || localIps()[0] || "agentos.local";
  res.json({
    deviceId,
    deviceName: setup?.deviceName || deviceId,
    configured: Boolean(setup),
    currentOs: process.platform,
    architecture: process.arch,
    lanIps: localIps(),
    setupUrl: `http://${host}:${port}/setup`,
    setupUrls: localIps().map((ip) => `http://${ip}:${port}/setup`),
    wifi: process.env.HOTSPOT_SSID
      ? { ssid: process.env.HOTSPOT_SSID, security: "WPA2" }
      : null,
    targets: setupTargets,
    agents: setupAgentInfo,
    setup,
  });
});
app.post("/api/setup/config", (req, res) => {
  if (!requireSetup(req, res)) return;
  const {
    os,
    agents = [],
    deviceName = "",
  } = req.body as Record<string, unknown>;
  if (
    typeof os !== "string" ||
    !setupOs.includes(os as (typeof setupOs)[number])
  )
    return res.status(400).json({ error: "Choose a supported OS target" });
  if (
    !Array.isArray(agents) ||
    agents.length > setupAgents.length ||
    !agents.every(
      (agent) =>
        typeof agent === "string" &&
        setupAgents.includes(agent as (typeof setupAgents)[number]),
    )
  )
    return res
      .status(400)
      .json({ error: "Invalid essential tools or AI agents" });
  const target = setupTargets.find((item) => item.id === os);
  if (!target?.supported)
    return res
      .status(400)
      .json({
        error: `${target?.label || os} is not supported on this device (${process.arch})`,
      });
  if (typeof deviceName !== "string" || deviceName.length > 64)
    return res.status(400).json({ error: "Invalid device name" });
  if (["queued", "running"].includes(readPlan()?.status))
    return res.status(409).json({ error: "Setup already in progress" });
  const plan = {
    deviceId,
    deviceName: deviceName.trim() || deviceId,
    os,
    agents,
    status: "queued",
    step: "Waiting for the setup runner",
    note: "OS selection records a preference only. Replacing the OS requires a separate confirmed image flash.",
    updatedAt: now(),
  };
  writeJson(setupConfigPath, plan);
  res.status(202).json(plan);
});
app.get("/api/v1/mission-control", (req, res) => {
  if (requireAdmin(req, res)) res.json(missionControl());
});
app.get("/api/v1/vms", (req, res) => {
  if (requireAdmin(req, res)) res.json(config.vms);
});
app.post("/api/v1/vms", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const {
    id: vmId,
    label,
    endpoint,
    tags = [],
  } = req.body as Record<string, unknown>;
  if (
    !validText(vmId, 64) ||
    !/^[a-z0-9-]+$/i.test(vmId) ||
    !validText(label, 80) ||
    !validText(endpoint, 500) ||
    !Array.isArray(tags) ||
    !tags.every((tag) => validText(tag, 32))
  )
    return res.status(400).json({ error: "Invalid VM definition" });
  if (config.vms.some((vm) => vm.id === vmId))
    return res.status(409).json({ error: "VM id already exists" });
  const vm: Vm = {
    id: vmId,
    label,
    endpoint,
    status: "available",
    tags,
    lastActionAt: now(),
  };
  config.vms.push(vm);
  record(actor(req), "vm.registered", `Registered VM ${label}`, vmId);
  res.status(201).json(vm);
});
app.post("/api/v1/vms/:id/assign", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const vm = config.vms.find((item) => item.id === req.params.id);
  const { assignedTo, room, workspaceId } = req.body as Record<string, unknown>;
  if (!vm) return res.status(404).json({ error: "VM not found" });
  if (!validText(assignedTo, 80) || !validText(room, 64))
    return res.status(400).json({ error: "assignedTo and room are required" });
  if (vm.status !== "available" || vm.assignedTo)
    return res
      .status(409)
      .json({ error: "Release the VM before assigning it" });
  vm.assignedTo = assignedTo;
  vm.room = room;
  vm.workspaceId = validText(workspaceId, 64) ? workspaceId : undefined;
  vm.status = "assigned";
  vm.lastActionAt = now();
  record(
    actor(req),
    "vm.assigned",
    `Assigned ${vm.label} to ${assignedTo} in ${room}`,
    vm.id,
  );
  res.json(vm);
});
app.post("/api/v1/vms/:id/action", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const vm = config.vms.find((item) => item.id === req.params.id);
  const action = (req.body as Record<string, unknown>).action;
  if (!vm) return res.status(404).json({ error: "VM not found" });
  const states: Record<string, VmStatus> = {
    start: "starting",
    stop: "stopping",
    maintenance: "maintenance",
    offline: "offline",
    ready: "available",
  };
  if (!validText(action, 24) || !Object.hasOwn(states, action))
    return res
      .status(400)
      .json({
        error: "Action must be start, stop, maintenance, offline, or ready",
      });
  if (vm.assignedTo)
    return res.status(409).json({ error: "Release the VM first" });
  vm.status = states[action];
  vm.lastActionAt = now();
  record(
    actor(req),
    `vm.${action}`,
    `${action} requested for ${vm.label}`,
    vm.id,
  );
  res.json(vm);
});
app.post("/api/v1/vms/:id/release", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const vm = config.vms.find((item) => item.id === req.params.id);
  if (!vm) return res.status(404).json({ error: "VM not found" });
  vm.assignedTo = undefined;
  vm.room = undefined;
  vm.workspaceId = undefined;
  vm.status = "available";
  vm.lastActionAt = now();
  record(actor(req), "vm.released", `Released ${vm.label}`, vm.id);
  res.json(vm);
});
app.get("/api/v1/agents", (req, res) => {
  if (requireAdmin(req, res)) res.json(config.agents);
});
app.put("/api/v1/agents", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const agents = req.body;
  if (
    !Array.isArray(agents) ||
    agents.length > 20 ||
    !agents.every(
      (a) =>
        a &&
        validText(a.id, 64) &&
        validText(a.label, 80) &&
        validText(a.model, 160) &&
        ["openai-compatible", "ollama", "custom"].includes(a.provider) &&
        typeof a.enabled === "boolean" &&
        Array.isArray(a.capabilities) &&
        a.capabilities.every((capability: unknown) =>
          validText(capability, 32),
        ) &&
        Number.isInteger(a.concurrency) &&
        a.concurrency >= 1 &&
        a.concurrency <= 16,
    )
  )
    return res.status(400).json({ error: "Invalid agent configuration" });
  if (
    new Set(agents.map((a) => a.id)).size !== agents.length ||
    agents.some((a) =>
      Object.keys(a).some(
        (k) =>
          ![
            "id",
            "label",
            "model",
            "provider",
            "enabled",
            "capabilities",
            "concurrency",
          ].includes(k),
      ),
    )
  )
    return res
      .status(400)
      .json({ error: "Use unique IDs and only documented agent fields" });
  config.agents = agents as AgentConfig[];
  record(
    actor(req),
    "agents.updated",
    `Updated ${agents.length} agent definitions`,
  );
  res.json(config.agents);
});
app.get("/api/v1/workspaces", (req, res) => {
  if (requireAdmin(req, res)) res.json(config.workspaces);
});
app.post("/api/v1/workspaces", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const {
    id: workspaceId,
    label,
    description = "",
    color = "#76e4f7",
  } = req.body as Record<string, unknown>;
  if (
    !validText(workspaceId, 64) ||
    !/^[a-z0-9-]+$/i.test(workspaceId) ||
    !validText(label, 80) ||
    typeof description !== "string" ||
    typeof color !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(color)
  )
    return res.status(400).json({ error: "Invalid workspace definition" });
  if (config.workspaces.some((workspace) => workspace.id === workspaceId))
    return res.status(409).json({ error: "Workspace id already exists" });
  const workspace: Workspace = {
    id: workspaceId,
    label,
    description,
    color,
    createdAt: now(),
  };
  config.workspaces.push(workspace);
  record(
    actor(req),
    "workspace.created",
    `Created workspace ${label}`,
    workspaceId,
  );
  res.status(201).json(workspace);
});

app.use(
  (
    error: unknown,
    _req: Request,
    res: Response,
    _next: express.NextFunction,
  ) => {
    const code = (error as { status?: number }).status;
    if (code === 400 || code === 413)
      return res.status(code).json({ error: "Invalid request body or size" });
    console.error(
      "AgentOS request failed",
      (error as NodeJS.ErrnoException).code || "internal error",
    );
    res.status(500).json({ error: "Server error; check storage and logs" });
  },
);
// Prefix channels so room names never overlap Socket.IO's private channels.
const channel = (name: string) => "room:" + name;
const getRoom = (name: string): RoomState =>
  rooms.get(name) ?? {
    brief: "# Shared project\n\nStart describing the work here.",
    tasks: [],
  };
const broadcastPresence = (room: string) =>
  io
    .to(channel(room))
    .emit("presence", [...(members.get(room)?.values() ?? [])]);
io.use((socket, next) => {
  const auth = socket.handshake.auth as Record<string, unknown>;
  if (!roomSecret)
    return next(new Error("Server ROOM_SECRET is not configured"));
  if (auth.secret !== roomSecret) return next(new Error("Invalid room secret"));
  if (!validText(auth.room, 64) || !validText(auth.name, 40))
    return next(new Error("Room and display name are required"));
  if ((members.get(auth.room.trim())?.size ?? 0) >= MAX_MEMBERS)
    return next(
      new Error(`This room already has ${MAX_MEMBERS} active members.`),
    );
  next();
});
io.on("connection", (socket: Socket) => {
  const auth = socket.handshake.auth as {
    room: string;
    name: string;
    color?: string;
    role?: Member["role"];
  };
  const room = auth.room.trim();
  const list = members.get(room) ?? new Map<string, Member>();
  const member: Member = {
    id: socket.id,
    name: auth.name.trim(),
    color:
      typeof auth.color === "string" && /^#[0-9a-f]{6}$/i.test(auth.color)
        ? auth.color
        : "#76e4f7",
    role: auth.role === "viewer" ? "viewer" : "editor",
  };
  list.set(socket.id, member);
  members.set(room, list);
  clearTimeout(expiry.get(room));
  expiry.delete(room);
  const state = getRoom(room);
  rooms.set(room, state);
  socket.join(channel(room));
  socket.emit("room:state", state);
  broadcastPresence(room);
  socket.on("cursor", (cursor: unknown) => {
    if (!cursor || typeof cursor !== "object") return;
    const { x, y } = cursor as { x?: unknown; y?: unknown };
    if (
      typeof x === "number" &&
      Number.isFinite(x) &&
      typeof y === "number" &&
      Number.isFinite(y)
    )
      socket.to(channel(room)).emit("cursor", { ...member, x, y });
  });
  socket.on("brief:update", (brief: unknown) => {
    if (
      typeof brief !== "string" ||
      brief.length > 20000 ||
      member.role === "viewer"
    )
      return;
    state.brief = brief;
    socket.to(channel(room)).emit("brief:update", brief);
  });
  socket.on("tasks:update", (tasks: unknown) => {
    if (
      !Array.isArray(tasks) ||
      tasks.length > 200 ||
      member.role === "viewer" ||
      !tasks.every(
        (task) =>
          task &&
          validText(task.id, 80) &&
          validText(task.title, 300) &&
          typeof task.done === "boolean",
      )
    )
      return;
    state.tasks = tasks.map(({ id, title, done }) => ({ id, title, done }));
    io.to(channel(room)).emit("tasks:update", state.tasks);
  });
  socket.on("ai:request", (request: unknown) => {
    if (member.role !== "viewer" && validText(request, 3000)) {
      try {
        record(
          member.name,
          "agent.requested",
          `${member.name} requested AI work in ${room}`,
        );
      } catch {
        socket.emit("room:error", "Request not sent: storage error");
        return;
      }
      const entry = {
        from: member.name,
        request,
        at: now(),
        senderId: member.id,
      };
      socket.emit("ai:request", entry);
      socket.to(channel(room)).emit("ai:request", entry);
    }
  });
  socket.on("disconnect", () => {
    list.delete(socket.id);
    if (list.size === 0) {
      members.delete(room);
      const old = rooms.get(room);
      expiry.set(
        room,
        setTimeout(
          () => {
            expiry.delete(room);
            if (!members.has(room) && rooms.get(room) === old)
              rooms.delete(room);
          },
          30 * 60 * 1000,
        ).unref(),
      );
    }
    broadcastPresence(room);
  });
});
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "127.0.0.1";
httpServer.listen(port, host, () => {
  const addr = httpServer.address();
  console.log(
    "AgentOS listening on " +
      host +
      ":" +
      (typeof addr === "object" ? addr?.port : port),
  );
});
