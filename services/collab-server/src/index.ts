import "dotenv/config";
import cors from "cors";
import express, { Request, Response } from "express";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server, Socket } from "socket.io";

const MAX_MEMBERS = 4;
type Task = { id: string; title: string; done: boolean; assignee?: string; ai?: boolean };
type RoomState = { brief: string; tasks: Task[] };
type Member = { id: string; name: string; color: string; role: "owner" | "editor" | "viewer" | "ai" };
type Vm = { id: string; label: string; endpoint: string; status: "available" | "assigned" | "offline"; assignedTo?: string; room?: string };
type AgentConfig = { id: string; label: string; provider: "openai-compatible" | "ollama" | "custom"; model: string; enabled: boolean };
type ServerConfig = { vms: Vm[]; agents: AgentConfig[] };

const validText = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const dataDir = process.env.DATA_DIR || "./data";
const configPath = join(dataDir, "agentos.json");
const loadConfig = (): ServerConfig => { try { return JSON.parse(readFileSync(configPath, "utf8")) as ServerConfig; } catch { return { vms: [], agents: [] }; } };
let config = loadConfig();
const saveConfig = () => { mkdirSync(dataDir, { recursive: true }); writeFileSync(configPath, JSON.stringify(config, null, 2)); };
const adminToken = process.env.ADMIN_TOKEN;
const isAdmin = (req: Request) => Boolean(adminToken) && req.header("authorization") === `Bearer ${adminToken}`;
const requireAdmin = (req: Request, res: Response): boolean => { if (!adminToken) { res.status(503).json({ error: "ADMIN_TOKEN is not configured" }); return false; } if (!isAdmin(req)) { res.status(401).json({ error: "Admin token required" }); return false; } return true; };

const rooms = new Map<string, RoomState>();
const members = new Map<string, Map<string, Member>>();
const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") || true }));
app.use(express.json({ limit: "64kb" }));
app.get("/health", (_req, res) => res.json({ ok: true, rooms: rooms.size, maxMembers: MAX_MEMBERS, server: "AgentOS" }));
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: process.env.CORS_ORIGIN?.split(",") || true } });

app.get("/api/v1/vms", (req, res) => { if (requireAdmin(req, res)) res.json(config.vms); });
app.post("/api/v1/vms", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const { id, label, endpoint } = req.body as Record<string, unknown>;
  if (!validText(id, 64) || !/^[a-z0-9-]+$/i.test(id) || !validText(label, 80) || !validText(endpoint, 500)) return res.status(400).json({ error: "id, label, and endpoint are required" });
  if (config.vms.some((vm) => vm.id === id)) return res.status(409).json({ error: "VM id already exists" });
  const vm: Vm = { id, label, endpoint, status: "available" };
  config.vms.push(vm); saveConfig(); io.emit("vms:update", config.vms); res.status(201).json(vm);
});
app.post("/api/v1/vms/:id/assign", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const vm = config.vms.find((item) => item.id === req.params.id);
  const { assignedTo, room } = req.body as Record<string, unknown>;
  if (!vm) return res.status(404).json({ error: "VM not found" });
  if (!validText(assignedTo, 80) || !validText(room, 64)) return res.status(400).json({ error: "assignedTo and room are required" });
  vm.assignedTo = assignedTo; vm.room = room; vm.status = "assigned"; saveConfig(); io.emit("vms:update", config.vms); res.json(vm);
});
app.post("/api/v1/vms/:id/release", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const vm = config.vms.find((item) => item.id === req.params.id);
  if (!vm) return res.status(404).json({ error: "VM not found" });
  vm.assignedTo = undefined; vm.room = undefined; vm.status = "available"; saveConfig(); io.emit("vms:update", config.vms); res.json(vm);
});
app.get("/api/v1/agents", (req, res) => { if (requireAdmin(req, res)) res.json(config.agents); });
app.put("/api/v1/agents", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const agents = req.body;
  if (!Array.isArray(agents) || agents.length > 20 || !agents.every((a) => a && validText(a.id, 64) && validText(a.label, 80) && validText(a.model, 160) && ["openai-compatible", "ollama", "custom"].includes(a.provider) && typeof a.enabled === "boolean")) return res.status(400).json({ error: "Invalid agent configuration" });
  config.agents = agents as AgentConfig[]; saveConfig(); io.emit("agents:update", config.agents); res.json(config.agents);
});

const getRoom = (name: string): RoomState => rooms.get(name) ?? { brief: "# Shared project\n\nStart describing the work here.", tasks: [] };
const broadcastPresence = (room: string) => io.to(room).emit("presence", [...(members.get(room)?.values() ?? [])]);
io.use((socket, next) => {
  const auth = socket.handshake.auth as Record<string, unknown>;
  const secret = process.env.ROOM_SECRET;
  if (!secret) return next(new Error("Server ROOM_SECRET is not configured"));
  if (auth.secret !== secret) return next(new Error("Invalid room secret"));
  if (!validText(auth.room, 64) || !validText(auth.name, 40)) return next(new Error("Room and display name are required"));
  if ((members.get(auth.room.trim())?.size ?? 0) >= MAX_MEMBERS) return next(new Error(`This room already has ${MAX_MEMBERS} active members.`));
  next();
});
io.on("connection", (socket: Socket) => {
  const auth = socket.handshake.auth as { room: string; name: string; color?: string; role?: Member["role"] };
  const room = auth.room.trim(); const list = members.get(room) ?? new Map<string, Member>();
  const member: Member = { id: socket.id, name: auth.name.trim(), color: auth.color || "#76e4f7", role: auth.role || "editor" };
  list.set(socket.id, member); members.set(room, list); const state = getRoom(room); rooms.set(room, state); socket.join(room);
  socket.emit("room:state", state); socket.emit("room:vms", config.vms.filter((vm) => vm.room === room)); broadcastPresence(room);
  socket.on("cursor", (cursor: unknown) => { if (!cursor || typeof cursor !== "object") return; const { x, y } = cursor as { x?: unknown; y?: unknown }; if (typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)) socket.to(room).emit("cursor", { ...member, x, y }); });
  socket.on("brief:update", (brief: unknown) => { if (!validText(brief, 20000) || member.role === "viewer") return; state.brief = brief; io.to(room).emit("brief:update", brief); });
  socket.on("tasks:update", (tasks: unknown) => { if (!Array.isArray(tasks) || tasks.length > 200 || member.role === "viewer") return; if (!tasks.every((t) => t && validText(t.id, 80) && validText(t.title, 300) && typeof t.done === "boolean")) return; state.tasks = tasks as Task[]; io.to(room).emit("tasks:update", state.tasks); });
  socket.on("ai:request", (request: unknown) => { if (validText(request, 3000)) io.to(room).emit("ai:request", { from: member.name, request, at: new Date().toISOString() }); });
  socket.on("disconnect", () => { list.delete(socket.id); if (list.size === 0) members.delete(room); broadcastPresence(room); });
});
const port = Number(process.env.PORT || 8787);
httpServer.listen(port, () => console.log(`AgentOS server listening on :${port}`));
