import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const path = new URL("../.env", import.meta.url);
const template = readFileSync(
  new URL("../.env.example", import.meta.url),
  "utf8",
);
try {
  writeFileSync(
    path,
    template.replace(
      /^(ROOM_SECRET|ADMIN_TOKEN)=$/gm,
      (key) => key + randomBytes(32).toString("hex"),
    ),
    { flag: "wx", mode: 0o600 },
  );
  console.log(
    "Created .env in the repository root. Copy ROOM_SECRET privately to join.",
  );
} catch (err) {
  if (err.code !== "EEXIST") throw err;
  console.log(
    "Kept existing .env. Check that ROOM_SECRET and ADMIN_TOKEN are set and distinct.",
  );
}
