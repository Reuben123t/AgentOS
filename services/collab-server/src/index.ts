import "dotenv/config";
import cors from "cors";
import express from "express";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Server, Socket } from "socket.io";

const MAX_MEMBERS = 4;
type Task = { id: string; title: string; done: boolean; assignee?: string; ai?: boolean };
type RoomState = { brief: string; tasks: Task[] };
type Member = { id: string; name: string; color: string; role: "owner" | "editor" | "viewer" | "ai" };
const rooms = new Map<string, RoomState>();
const members = new Map<string, Map<string, Member>>();

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") || true }));
app.get("/health", (_req, res) => res.json({ ok: true, rooms: rooms.size, maxMembers: MAX_MEMBERS }));
const webRoot = fileURLToPath(new URL("../../../apps/desktop/dist/", import.meta.url));
if (existsSync(webRoot)) {
  app.use(express.static(webRoot));
  app.get("*", (_req, res) => res.sendFile("index.html", { root: webRoot }));
}
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: process.env.CORS_ORIGIN?.split(",") || true } });

const getRoom = (name: string): RoomState => rooms.get(name) ?? { brief: "# Shared project\n\nStart describing the work here.", tasks: [] };
const validText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const broadcastPresence = (room: string) => io.to(room).emit("presence", [...(members.get(room)?.values() ?? [])]);

io.use((socket, next) => {
  const auth = socket.handshake.auth as Record<string, unknown>;
  const secret = process.env.ROOM_SECRET;
  if (secret && auth.secret !== secret) return next(new Error("Invalid room secret"));
  if (!validText(auth.room, 64) || !validText(auth.name, 40)) return next(new Error("Room and display name are required"));
  if ((members.get(auth.room.trim())?.size ?? 0) >= MAX_MEMBERS) return next(new Error(`This room already has ${MAX_MEMBERS} active members.`));
  next();
});

io.on("connection", (socket: Socket) => {
  const auth = socket.handshake.auth as { room: string; name: string; color?: string; role?: Member["role"] };
  const room = auth.room.trim();
  const list = members.get(room) ?? new Map<string, Member>();
  const member: Member = { id: socket.id, name: auth.name.trim(), color: auth.color || "#76e4f7", role: auth.role || "editor" };
  list.set(socket.id, member); members.set(room, list);
  const state = getRoom(room); rooms.set(room, state);
  socket.join(room);
  socket.emit("room:state", state);
  broadcastPresence(room);

  socket.on("cursor", (cursor: unknown) => {
    if (!cursor || typeof cursor !== "object") return;
    const { x, y } = cursor as { x?: unknown; y?: unknown };
    if (typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)) socket.to(room).emit("cursor", { ...member, x, y });
  });
  socket.on("brief:update", (brief: unknown) => {
    if (!validText(brief, 20000) || member.role === "viewer") return;
    state.brief = brief; io.to(room).emit("brief:update", brief);
  });
  socket.on("tasks:update", (tasks: unknown) => {
    if (!Array.isArray(tasks) || tasks.length > 200 || member.role === "viewer") return;
    const clean = tasks.every((t) => t && validText(t.id, 80) && validText(t.title, 300) && typeof t.done === "boolean");
    if (!clean) return;
    state.tasks = tasks as Task[]; io.to(room).emit("tasks:update", state.tasks);
  });
  socket.on("ai:request", (request: unknown) => {
    if (!validText(request, 3000)) return;
    io.to(room).emit("ai:request", { from: member.name, request, at: new Date().toISOString() });
  });
  socket.on("disconnect", () => { list.delete(socket.id); if (list.size === 0) members.delete(room); broadcastPresence(room); });
});

const port = Number(process.env.PORT || 8787);
httpServer.listen(port, () => console.log(`AgentOS relay listening on :${port}`));
