import { chromium } from "playwright";
import { createServer } from "vite";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";

const DATA_DIR = mkdtempSync(join(tmpdir(), "agentos-ui-"));
const random = () => randomBytes(24).toString("hex");
const ROOM_SECRET = random(),
  ADMIN_TOKEN = random(),
  SETUP_PASSWORD = random();
const server = spawn(
  process.execPath,
  ["services/collab-server/dist/index.js"],
  {
    env: {
      PATH: process.env.PATH,
      HOST: "127.0.0.1",
      PORT: "0",
      DATA_DIR,
      ROOM_SECRET,
      ADMIN_TOKEN,
      SETUP_PASSWORD,
      SETUP_ENABLED: "1",
      CORS_ORIGIN: "http://127.0.0.1:1420",
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
let vite, browser;
const exited = once(server, "exit");
try {
  const line = await Promise.race([
    once(server.stdout, "data").then(([data]) => String(data)),
    exited.then(() => {
      throw Error("Server failed to start");
    }),
  ]);
  const address = "http://" + line.match(/127\.0\.0\.1:\d+/)[0];
  vite = await createServer({
    root: "apps/desktop",
    server: { host: "127.0.0.1", port: 1420, strictPort: true },
  });
  await vite.listen();
  browser = await chromium.launch();
  const errors = [];
  async function joinRoom(name, color) {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 720 },
    });
    page.on("pageerror", (e) => errors.push(String(e)));
    page.setDefaultTimeout(5500);
    await page.goto("http://127.0.0.1:1420");
    for (const [label, text] of [
      ["Server URL", address],
      ["Room", "release-lab"],
      ["Room secret", ROOM_SECRET],
      ["Your display name", name],
      ["Pointer color", color],
    ])
      await page.getByLabel(label, { exact: true }).fill(text);
    await page.getByText("Connect to AgentOS").click();
    await page.locator(".online").waitFor();
    assert.ok(
      !(await page.evaluate(() => JSON.stringify(localStorage))).includes(
        ROOM_SECRET,
      ),
    );
    return page;
  }
  const a = await joinRoom("Mira", "#76e4f7"),
    b = await joinRoom("Theo", "#ffb648"),
    c = await joinRoom("Sam", "#af9aff");
  await a.getByText("3/4 connected").waitFor();
  await a
    .getByLabel("Shared project brief")
    .fill(
      "Pi 4  /  Friday field test\n\nCan three people run a release review on one small server? Start with a clean image, connect over Ethernet, then try the hotspot with the cable unplugged.",
    );
  await b.waitForFunction(() =>
    document.querySelector("textarea").value.includes("Friday"),
  );
  for (const task of [
    "Verify the image checksum",
    "Join the room from Linux and Windows",
    "Test reconnect after switching networks",
    "Write down first-boot timings",
  ]) {
    await a.getByPlaceholder("Add a shared task").fill(task);
    await a.getByText("Add", { exact: true }).click();
    await b.getByText(task).waitFor();
  }
  await b.getByRole("checkbox").first().check();
  await a.locator("li .done").waitFor();
  await b
    .getByPlaceholder(/Example/)
    .fill("Draft a checklist for the Ethernet to Wi-Fi handoff.");
  await b.getByText("Send request").click();
  await a.locator(".feed").waitFor();
  assert.equal(await b.locator(".feed").count(), 1);
  await b.mouse.move(914, 217);
  await c.mouse.move(568, 490);
  await a.locator(".cursor").nth(1).waitFor();
  await a.locator("header strong").click();
  if (process.env.CAPTURE_README === "1")
    await a.screenshot({ path: "docs/workspace.png" });
  await a.getByText("Admin", { exact: true }).click();
  await a.getByPlaceholder(/Admin token/).fill(ADMIN_TOKEN);
  await a.getByText("Load", { exact: true }).click();
  await a.getByText("VM fleet").waitFor();
  await a.getByText("Admin", { exact: true }).click();
  await a.getByText("Admin", { exact: true }).click();
  assert.equal(await a.getByPlaceholder(/Admin token/).inputValue(), "");
  await c.close();
  await a.getByText("2/4 connected").waitFor();
  assert.equal(await a.locator(".cursor").count(), 1);
  const portal = await browser.newPage();
  portal.setDefaultTimeout(5000);
  portal.on("pageerror", (e) => errors.push(String(e)));
  await portal.goto(address + "/setup");
  await portal.locator("#password").fill(SETUP_PASSWORD);
  await portal.locator("#unlock").click();
  await portal.locator("#submit").click();
  await portal.getByText(/Waiting for the setup runner/).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Passed: three clients, live edits, request feed, admin session, presence and setup portal.",
  );
} finally {
  await browser?.close();
  await vite?.close();
  server.kill();
  await exited;
  rmSync(DATA_DIR, { recursive: true, force: true });
}
