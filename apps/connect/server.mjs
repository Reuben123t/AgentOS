import { createServer } from "node:http";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { isIPv4 } from "node:net";
import { pathToFileURL } from "node:url";
import { Server } from "socket.io";

const html = readFileSync(new URL("./index.html", import.meta.url));
const MB = 1024 * 1024;
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const password = () =>
  Array.from({ length: 3 }, () =>
    Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join(
      "",
    ),
  ).join("-");
export function privateIP(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}
export function address(interfaces = networkInterfaces()) {
  const ips = Object.entries(interfaces)
    .filter(([dev]) => /^(eth|en|wl|ts|tailscale)/.test(dev))
    .flatMap(([, entries]) => entries || []);
  return ips.find((i) => !i.internal && privateIP(i.address))?.address;
}
export function frame(ip, key, rows, columns) {
  const lines = ["IP: " + (ip || "—"), "Password: " + key];
  const top = Math.max(1, Math.floor(rows / 2) - 1);
  const left = Math.max(1, Math.floor((columns - lines[1].length) / 2) + 1);
  return (
    "\x1b[?25l\x1b[0m\x1b[37;40m\x1b[2J\x1b[3J" +
    lines.map((s, i) => "\x1b[" + (top + 2 * i) + ";" + left + "H" + s).join("")
  );
}

export function createRoom(key) {
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ws:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    res.end(html);
  });
  server.on("connection", (s) => {
    if (!privateIP(s.remoteAddress) || !privateIP(s.localAddress)) s.destroy();
  });
  const io = new Server(server, {
    transports: ["websocket"],
    maxHttpBufferSize: 5 * MB + 4096,
    connectTimeout: 8000,
    allowRequest(req, done) {
      const origin = req.headers.origin;
      done(
        null,
        !origin || origin === "null" || origin === "http://" + req.headers.host,
      );
    },
  });
  const people = new Map(),
    files = new Map(),
    messages = [];
  let brief = "",
    version = 0,
    bot = null,
    busy = false;
  const text = (v, n) => typeof v === "string" && v.trim() && v.length <= n;
  const roster = () => io.emit("people", [...people.values()], Boolean(bot));
  const list = () => Array.from(files.values(), ({ bytes, ...meta }) => meta);
  const post = (name, body, kind = "chat") => {
    const m = { name, body, kind, at: Date.now() };
    messages.push(m);
    if (messages.length > 100) messages.shift();
    io.emit("post", m);
  };
  const assistant = io.of("/assistant");
  function requirePassword(socket, next) {
    if (socket.handshake.auth?.password !== key)
      return next(Error("Check the password on the monitor."));
    next();
  }
  assistant.use(requirePassword);
  assistant.use((s, next) =>
    next(bot ? Error("An assistant is already online.") : undefined),
  );
  assistant.on("connection", (s) => {
    if (bot) return s.disconnect(true);
    bot = s;
    roster();
    s.on("disconnect", () => {
      bot = null;
      roster();
    });
  });
  io.use(requirePassword);
  io.use((socket, next) => {
    const auth = socket.handshake.auth;
    if (!text(auth.name, 30)) return next(Error("Enter your name."));
    if (people.size >= 5) return next(Error("All five seats are taken."));
    if (
      [...people.values()].some(
        (n) => n.toLowerCase() === auth.name.trim().toLowerCase(),
      )
    )
      return next(Error("That name is in use."));
    next();
  });
  io.on("connection", (s) => {
    if (people.size >= 5) return s.disconnect(true);
    const name = s.handshake.auth.name.trim();
    people.set(s.id, name);
    s.emit("snapshot", { brief, version, messages, files: list() });
    roster();
    s.on("disconnect", () => {
      people.delete(s.id);
      roster();
    });
    s.on("chat", (body) => {
      if (text(body, 2000)) post(name, body.trim());
    });
    s.on("edit", (value, expected, reply) => {
      if (
        typeof reply !== "function" ||
        typeof value !== "string" ||
        value.length > 20000
      )
        return;
      if (expected !== version)
        return reply({ conflict: true, brief, version });
      brief = value;
      version++;
      s.broadcast.emit("notes", brief, version);
      reply({ version });
    });
    s.on("share", (filename, bytes, reply) => {
      if (typeof reply !== "function") return;
      if (
        !text(filename, 255) ||
        !Buffer.isBuffer(bytes) ||
        bytes.length > 5 * MB
      )
        return reply("Choose a file up to 5 MB.");
      if (
        files.size >= 40 ||
        [...files.values()].reduce((n, f) => n + f.size, bytes.length) > 25 * MB
      )
        return reply("Room storage full. Remove a file first.");
      const id = randomUUID();
      files.set(id, {
        id,
        filename: filename.replace(/[\\/\x00-\x1f\u202a-\u202e]/g, "_"),
        name,
        bytes,
        size: bytes.length,
      });
      io.emit("files", list());
      reply(null);
    });
    s.on("get", (id, reply) => {
      if (typeof reply === "function") reply(files.get(id)?.bytes ?? null);
    });
    s.on("remove", (id) => {
      if (files.delete(id)) io.emit("files", list());
    });
    s.on("ask", async (prompt) => {
      if (!text(prompt, 2000)) return;
      if (!bot || busy)
        return s.emit(
          "notice",
          busy ? "Assistant busy. Try again shortly." : "Assistant offline.",
        );
      busy = true;
      post(name, prompt, "ask");
      try {
        const answer = await bot
          .timeout(125000)
          .emitWithAck("question", prompt);
        if (!text(answer, 6000)) throw Error();
        post("Ollama", answer, "answer");
      } catch {
        post("Ollama", "No reply. Check the assistant laptop.", "answer");
      } finally {
        busy = false;
      }
    });
  });
  return { server, io };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const key = password();
  const { server } = createRoom(key);
  server.listen(
    8788,
    process.env.CONNECT_LAN === "1" ? "0.0.0.0" : "127.0.0.1",
    () => {
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(true);
        process.stdin.on("data", (buf) => {
          if (buf.includes(3) && process.env.CONNECT_LAN !== "1")
            process.exit();
        });
      }
      let last = "";
      function draw() {
        let ip = process.env.CONNECT_LAN === "1" ? address() : "127.0.0.1";
        if (!ip)
          try {
            const ts = readFileSync(
              "/run/agentos-connect-ip/private",
              "utf8",
            ).trim();
            if (privateIP(ts)) ip = ts;
          } catch {}
        const next = frame(
          ip,
          key,
          process.stdout.rows || 24,
          process.stdout.columns || 80,
        );
        if (last !== next) {
          process.stdout.write(next);
          last = next;
        }
      }
      draw();
      setInterval(draw, 4000);
    },
  );
}
