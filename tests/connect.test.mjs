import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { io } from "socket.io-client";
import {
  address,
  createRoom,
  frame,
  password,
  privateIP,
} from "../apps/connect/server.mjs";

test("monitor contains only the private IP and a fresh team password", () => {
  const ip = address({
    lo: [{ address: "127.0.0.1", internal: true }],
    wlan0: [{ address: "2001:db8::1" }, { address: "192.168.2.3" }],
  });
  const key = password();
  assert.equal(ip, "192.168.2.3");
  assert(!privateIP("8.8.8.8"));
  assert(privateIP("100.64.32.4"));
  assert.match(key, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){2}$/);
  assert.notEqual(password(), key);
  assert.equal(
    frame(ip, key, 30, 80).replace(/\x1b\[[?\d;]*[A-Za-z]/g, ""),
    "IP: " + ip + "Password: " + key,
  );
});
test(
  "Connect: password, five seats, shared work, isolated AI and seat reuse",
  { timeout: 10000 },
  async (t) => {
    const key = password();
    const { server, io: hub } = createRoom(key);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port;
    const clients = [];
    t.after(() => {
      clients.forEach((c) => c.disconnect());
      hub.close();
    });
    async function join(name, secret = key, event = "snapshot", path = "") {
      const s = io(url + path, {
        auth: { name, password: secret },
        transports: ["websocket"],
        reconnection: false,
        forceNew: true,
      });
      clients.push(s);
      const [result] = await once(s, event);
      return { s, result };
    }
    assert.match(
      (await join("bad", "wrong", "connect_error")).result.message,
      /password/,
    );
    const { s: a } = await join("A");
    const { s: b } = await join("B");
    for (const n of ["C", "D", "E"]) await join(n);
    assert.match(
      (await join("F", key, "connect_error")).result.message,
      /five/,
    );
    const { s: bot } = await join("bot", key, "connect", "/assistant");
    const seen = [];
    bot.onAny((e) => seen.push(e));
    bot.on("question", (q, cb) => cb("Answer: " + q));
    const msg = once(b, "post");
    a.emit("chat", "Hello");
    assert.equal((await msg)[0].body, "Hello");
    const notes = once(b, "notes");
    assert.equal((await a.emitWithAck("edit", "notes", 0)).version, 1);
    assert.deepEqual(await notes, ["notes", 1]);
    assert.equal((await b.emitWithAck("edit", "old", 0)).conflict, true);
    const file = once(b, "files");
    assert.equal(
      await a.emitWithAck("share", "sample.txt", Buffer.from("sample")),
      null,
    );
    const [[{ id }]] = await file;
    assert.equal((await b.emitWithAck("get", id)).toString(), "sample");
    const reply = new Promise((resolve) =>
      b.on("post", (m) => {
        if (m.kind === "answer") resolve(m.body);
      }),
    );
    a.emit("ask", "test");
    assert.equal(await reply, "Answer: test");
    assert.deepEqual(seen, ["question"]);
    const left = once(b, "people");
    a.disconnect();
    assert.equal((await left)[0].length, 4);
    assert.equal((await join("F")).result.brief, "notes");
  },
);
