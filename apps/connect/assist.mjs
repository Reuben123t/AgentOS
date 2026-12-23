// Opt-in laptop companion. No shell, file tools or remote model downloads.
import { io } from "socket.io-client";
import { isIPv4 } from "node:net";
import { createInterface } from "node:readline/promises";
const ip = process.argv[2];
if (!isIPv4(ip) || !process.stdin.isTTY)
  throw Error("Run in a terminal: node apps/connect/assist.mjs IP");
const rl = createInterface({ input: process.stdin, terminal: false });
process.stdout.write("Team password (hidden): ");
process.stdin.setRawMode(true);
let password = "";
try {
  password = await new Promise((resolve) => {
    let value = "";
    function input(b) {
      for (const c of b.toString()) {
        if (c === "\x03" || c === "\r" || c === "\n") {
          process.stdin.off("data", input);
          resolve(c === "\x03" ? "" : value);
          return;
        }
        if (c === "\x7f") value = value.slice(0, -1);
        else if (/[A-Za-z0-9-]/.test(c)) value += c;
      }
    }
    process.stdin.on("data", input);
  });
} finally {
  process.stdin.setRawMode(false);
  rl.close();
  console.log();
}
if (!password) process.exit(1);
const client = io("http://" + ip + ":8788/assistant", {
  auth: { password: password.toUpperCase() },
  transports: ["websocket"],
  reconnection: false,
});
client.on("connect", () =>
  console.log(
    "Assistant online. Only explicit Ask requests go to local llama3.2. Ctrl+C to stop.",
  ),
);
client.on("connect_error", (err) => {
  console.error(err.message);
  process.exit(1);
});
client.on("disconnect", () => process.exit());
let pending = false;
client.on("question", async (prompt, reply) => {
  if (
    typeof reply !== "function" ||
    typeof prompt !== "string" ||
    prompt.length > 2000 ||
    pending
  )
    return;
  pending = true;
  try {
    const r = await fetch("http://127.0.0.1:11434/api/generate", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "llama3.2",
        prompt,
        stream: false,
        options: { num_predict: 512 },
      }),
      signal: AbortSignal.timeout(120000),
    });
    if (!r.ok) throw Error();
    reply((await r.json()).response.slice(0, 6000));
  } catch {
    reply(
      "Local llama3.2 is unavailable. Check Ollama on the assistant laptop.",
    );
  } finally {
    pending = false;
  }
});
