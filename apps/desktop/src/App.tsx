import { FormEvent, MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";

type Member = { id: string; name: string; color: string; role: string };
type Cursor = Member & { x: number; y: number };
type Task = { id: string; title: string; done: boolean; assignee?: string; ai?: boolean };
type Settings = { url: string; room: string; secret: string; name: string; color: string };
const defaultRelay = typeof window !== "undefined" && /^https?:$/.test(window.location.protocol) ? window.location.origin : "http://localhost:8787";
const defaultSettings: Settings = { url: defaultRelay, room: "my-team", secret: "", name: "", color: "#76e4f7" };
const loadSettings = (): Settings => ({ ...defaultSettings, ...JSON.parse(localStorage.getItem("agentos-settings") || "{}") });

export function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [openSettings, setOpenSettings] = useState(!settings.name);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [members, setMembers] = useState<Member[]>([]);
  const [cursors, setCursors] = useState<Record<string, Cursor>>({});
  const [brief, setBrief] = useState("# Shared project\n\nStart describing the work here.");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [newTask, setNewTask] = useState("");
  const [aiRequest, setAiRequest] = useState("");
  const [feed, setFeed] = useState<string[]>([]);
  const board = useRef<HTMLDivElement>(null);

  useEffect(() => { return () => { socket?.disconnect(); }; }, [socket]);
  const connect = (event: FormEvent) => {
    event.preventDefault();
    localStorage.setItem("agentos-settings", JSON.stringify(settings));
    socket?.disconnect(); setError("");
    const next = io(settings.url, { auth: { ...settings }, transports: ["websocket"] });
    next.on("connect", () => { setConnected(true); setOpenSettings(false); });
    next.on("connect_error", (e) => { setConnected(false); setError(e.message); });
    next.on("room:error", setError); next.on("disconnect", () => setConnected(false));
    next.on("presence", setMembers); next.on("room:state", (s) => { setBrief(s.brief); setTasks(s.tasks); });
    next.on("brief:update", setBrief); next.on("tasks:update", setTasks);
    next.on("cursor", (cursor: Cursor) => setCursors((old) => ({ ...old, [cursor.id]: cursor })));
    next.on("ai:request", (request) => setFeed((old) => [`${request.from}: ${request.request}`, ...old].slice(0, 6)));
    setSocket(next);
  };
  const updateBrief = (value: string) => { setBrief(value); socket?.emit("brief:update", value); };
  const updateTasks = (next: Task[]) => { setTasks(next); socket?.emit("tasks:update", next); };
  const addTask = (event: FormEvent) => { event.preventDefault(); const title = newTask.trim(); if (!title) return; updateTasks([...tasks, { id: crypto.randomUUID(), title, done: false }]); setNewTask(""); };
  const toggleTask = (id: string) => updateTasks(tasks.map((task) => task.id === id ? { ...task, done: !task.done } : task));
  const requestAi = (event: FormEvent) => { event.preventDefault(); const request = aiRequest.trim(); if (!request) return; socket?.emit("ai:request", request); setFeed((old) => [`You: ${request}`, ...old].slice(0, 6)); setAiRequest(""); };
  const trackCursor = (event: MouseEvent<HTMLDivElement>) => { const rect = board.current?.getBoundingClientRect(); if (!rect) return; socket?.emit("cursor", { x: event.clientX - rect.left, y: event.clientY - rect.top }); };
  const online = useMemo(() => members.filter((member) => member.role !== "ai").length, [members]);

  return <main>
    <header><div><strong>AgentOS</strong><span> collaborative workspace</span></div><div className={connected ? "status online" : "status"}>{connected ? `${online}/4 connected` : "offline"}</div><button onClick={() => setOpenSettings(true)}>Connection</button></header>
    {openSettings && <section className="modal"><form onSubmit={connect}><h2>Join a workspace</h2><label>Relay URL<input required value={settings.url} onChange={(e) => setSettings({ ...settings, url: e.target.value })}/></label><label>Room<input required maxLength={64} value={settings.room} onChange={(e) => setSettings({ ...settings, room: e.target.value })}/></label><label>Shared room secret<input type="password" value={settings.secret} onChange={(e) => setSettings({ ...settings, secret: e.target.value })}/></label><label>Your display name<input required maxLength={40} value={settings.name} onChange={(e) => setSettings({ ...settings, name: e.target.value })}/></label><label>Pointer color<input type="color" value={settings.color} onChange={(e) => setSettings({ ...settings, color: e.target.value })}/></label>{error && <p className="error">{error}</p>}<button type="submit">Connect</button></form></section>}
    <div className="layout" ref={board} onMouseMove={trackCursor}>
      {Object.values(cursors).map((c) => <div className="cursor" key={c.id} style={{ left: c.x, top: c.y, color: c.color }}><i>➤</i><b>{c.name}</b></div>)}
      <aside><h3>People · {online}/4</h3>{members.map((member) => <p key={member.id}><i className="dot" style={{ background: member.color }}/>{member.name}<small>{member.role}</small></p>)}<hr/><h3>AI activity</h3>{feed.length ? feed.map((entry, i) => <p className="feed" key={i}>{entry}</p>) : <p className="muted">Ask the team AI to begin.</p>}</aside>
      <section className="workspace"><div className="panel"><h2>Project brief</h2><textarea aria-label="Shared project brief" value={brief} onChange={(e) => updateBrief(e.target.value)} /></div><div className="panel"><h2>Team tasks</h2><form onSubmit={addTask} className="inline"><input value={newTask} maxLength={300} onChange={(e) => setNewTask(e.target.value)} placeholder="Add a shared task"/><button>Add</button></form><ul>{tasks.map((task) => <li key={task.id}><input type="checkbox" checked={task.done} onChange={() => toggleTask(task.id)}/><span className={task.done ? "done" : ""}>{task.title}</span></li>)}</ul></div><div className="panel"><h2>AI work request</h2><p className="muted">Visible to the full room. A connected approved agent can pick it up.</p><form onSubmit={requestAi}><textarea value={aiRequest} maxLength={3000} onChange={(e) => setAiRequest(e.target.value)} placeholder="Example: review the auth flow and propose tests"/><button>Send to AI lane</button></form></div></section>
    </div>
  </main>;
}
