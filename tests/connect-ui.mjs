import { chromium } from "playwright";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createRoom, password } from "../apps/connect/server.mjs";
import { pathToFileURL } from "node:url";
const key = password();
const { server, io } = createRoom(key);
server.listen(8788, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch();
try {
  const errors = [];
  async function open(name, mobile = false, local = false) {
    const page = await browser.newPage({
      viewport: mobile
        ? { width: 375, height: 812 }
        : { width: 1280, height: 850 },
    });
    page.setDefaultTimeout(7000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(
      local ? pathToFileURL(process.argv[2]).href : "http://127.0.0.1:8788/",
    );
    if (local) await page.fill("#host", "127.0.0.1");
    await page.fill("#name", name);
    await page.fill("#key", key);
    await page.click("#join");
    await page.locator("#room").waitFor();
    return page;
  }
  const a = await open("Owner"),
    b = await open("Mobile", true);
  if (process.argv[2]) await open("Laptop", false, true);
  await a.fill("#text", "Team hello");
  await a.click("#compose button.primary");
  await b.getByText("Team hello").waitFor();
  await b.fill("#notes", "Mobile notes");
  await b.click("#save");
  await a.waitForFunction(
    () => document.getElementById("notes").value === "Mobile notes",
  );
  await a.setInputFiles("#file", {
    name: "sample.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("sample"),
  });
  const download = b.waitForEvent("download");
  await b.getByText("sample.txt").click();
  assert.equal((await download).suggestedFilename(), "sample.txt");
  assert(
    await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  assert.deepEqual(errors, []);
  console.log("Browser checks passed");
} finally {
  await browser.close();
  io.close();
}
