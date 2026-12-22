import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { io } from "socket.io-client";

const random = () => randomBytes(24).toString("hex");
const secret = random(),
  admin = random(),
  setup = random(),
  wifi = random();
const auth = { authorization: "Bearer " + admin };
const unlock = { "x-agentos-setup-password": setup };
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), "agentos-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function start(t, overrides = {}) {
  const dir = directory(t);
  const proc = spawn(
    process.execPath,
    ["services/collab-server/dist/index.js"],
    {
      env: {
        PATH: process.env.PATH,
        HOST: "127.0.0.1",
        PORT: "0",
        DATA_DIR: dir,
        ROOM_SECRET: secret,
        ADMIN_TOKEN: admin,
        SETUP_PASSWORD: setup,
        HOTSPOT_PASSWORD: wifi,
        HOTSPOT_SSID: "sample",
        SETUP_ENABLED: "0",
        CORS_ORIGIN: "http://localhost:1420",
        ...overrides,
      },
    },
  );
  const exit = once(proc, "exit");
  t.after(async () => {
    if (proc.exitCode === null) proc.kill();
    await exit;
  });
  let logs = "";
  proc.stderr.on("data", (b) => (logs += b));
  const url = await Promise.race([
    new Promise((resolve) =>
      proc.stdout.on("data", (b) => {
        const match = b.toString().match(/127\.0\.0\.1:(\d+)/);
        if (match) resolve("http://" + match[0]);
      }),
    ),
    exit.then(() => {
      throw Error(logs || "Server exited");
    }),
  ]);
  const api = (path, headers = {}, body, method = body ? "POST" : "GET") =>
    fetch(url + path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  function client(name, room = "demo", extra = {}) {
    const socket = io(url, {
      autoConnect: false,
      forceNew: true,
      transports: ["websocket"],
      reconnection: false,
      auth: { room, name, secret, ...extra },
    });
    t.after(() => socket.disconnect());
    return socket;
  }
  async function joinRoom(...args) {
    const socket = client(...args);
    const ready = event(socket, "room:state");
    socket.connect();
    const state = await ready;
    return { socket, state };
  }
  return { api, client, joinRoom, dir };
}
function event(socket, key) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Timeout: " + key)), 4000);
    socket.once(key, (value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

test("startup rejects shared credentials and preserves invalid JSON", async (t) => {
  await assert.rejects(
    start(t, { ADMIN_TOKEN: secret }),
    /distinct credentials/,
  );
  const dir = directory(t),
    file = join(dir, "agentos.json");
  writeFileSync(file, "{");
  await assert.rejects(start(t, { DATA_DIR: dir }), /SyntaxError/);
  assert.equal(readFileSync(file, "utf8"), "{");
});
test("the local server does not expose setup or Wi-Fi credentials", async (t) => {
  const { api } = await start(t);
  assert.equal((await api("/health")).status, 200);
  assert.deepEqual(await (await api("/api/onboarding")).json(), {
    publicUrl: null,
    setupEnabled: false,
  });
  assert.equal((await api("/setup")).status, 404);
  assert.equal((await api("/api/setup/status", unlock)).status, 404);
});
test("room authentication and four-person cap; a seat can be reused", async (t) => {
  const { client, joinRoom } = await start(t);
  async function rejected(socket, pattern) {
    const error = event(socket, "connect_error");
    socket.connect();
    assert.match((await error).message, pattern);
  }
  await rejected(client("A", "demo", { secret: "wrong" }), /secret/);
  const { socket } = await joinRoom("A");
  const { socket: b } = await joinRoom("B");
  await joinRoom("C");
  await joinRoom("D");
  await rejected(client("E", " demo "), /4 active/);
  const left = event(b, "presence");
  socket.disconnect();
  assert.equal((await left).length, 3);
  await joinRoom("E");
});
test("brief edits, clearing, tasks, rejoin and room separation", async (t) => {
  const { joinRoom } = await start(t);
  const { socket: a } = await joinRoom("A"),
    { socket: b } = await joinRoom("B");
  for (const text of ["Release checklist", ""]) {
    const next = event(b, "brief:update");
    a.emit("brief:update", text);
    assert.equal(await next, text);
  }
  const tasks = [{ id: "task", title: "Run tests", done: false }];
  const update = event(b, "tasks:update");
  a.emit("tasks:update", tasks);
  assert.deepEqual(await update, tasks);
  assert.deepEqual((await joinRoom("C")).state, { brief: "", tasks });
  assert.deepEqual((await joinRoom("A", "other")).state.tasks, []);
});
test("admin data stays on the API and VM assignments must be released", async (t) => {
  const { api, joinRoom, dir } = await start(t);
  const { socket } = await joinRoom("A");
  const events = [];
  socket.onAny((key) => events.push(key));
  const path = "/api/v1/vms";
  assert.equal((await api("/api/v1/mission-control")).status, 401);
  assert.equal(
    (
      await api(path, auth, {
        id: "lab",
        label: "Bench",
        endpoint: "inventory:01",
      })
    ).status,
    201,
  );
  const assign = () =>
    api(path + "/lab/assign", auth, { room: "demo", assignedTo: "A" });
  assert.equal((await assign()).status, 200);
  assert.equal((await assign()).status, 409);
  assert.equal((await api(path + "/lab/release", auth, {})).status, 200);
  const sent = event(socket, "ai:request");
  socket.emit("ai:request", "Check build");
  assert.equal((await sent).request, "Check build");
  assert.ok(!events.includes("control:update"));
  const saved = JSON.parse(readFileSync(join(dir, "agentos.json"), "utf8"));
  assert.equal(saved.vms[0].status, "available");
  assert.ok(!JSON.stringify(saved).includes("Check build"));
  const again = await start(t, { DATA_DIR: dir });
  assert.deepEqual(await (await again.api(path, auth)).json(), saved.vms);
});
test("documented agent definitions round-trip; duplicate IDs and extra fields are rejected", async (t) => {
  const { api } = await start(t),
    path = "/api/v1/agents";
  const agents = JSON.parse(readFileSync("config/agents.example.json", "utf8"));
  assert.equal((await api(path, auth, agents, "PUT")).status, 200);
  assert.deepEqual(await (await api(path, auth)).json(), agents);
  assert.equal(
    (await api(path, auth, [...agents, agents[0]], "PUT")).status,
    400,
  );
  assert.equal(
    (await api(path, auth, [{ ...agents[0], key: "unused" }], "PUT")).status,
    400,
  );
});
test("setup requires its own password and preserves an in-flight plan", async (t) => {
  const { api } = await start(t, { SETUP_ENABLED: "1" });
  const path = "/api/setup/config",
    plan = { os: "ubuntu", agents: ["git"] };
  assert.equal((await api("/api/setup/status", auth)).status, 401);
  assert.equal((await api(path, {}, plan)).status, 401);
  assert.equal(
    (await api(path, unlock, { ...plan, agents: ["unknown"] })).status,
    400,
  );
  assert.equal((await api(path, unlock, plan)).status, 202);
  assert.equal((await api(path, unlock, { ...plan, agents: [] })).status, 409);
  const status = await (await api("/api/setup/status", unlock)).json();
  assert.deepEqual(status.setup.agents, ["git"]);
  assert.ok(!JSON.stringify(status).includes(wifi));
});
