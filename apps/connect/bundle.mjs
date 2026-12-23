import { readFileSync, writeFileSync } from "node:fs";
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const js = read(
  "../../node_modules/socket.io-client/dist/socket.io.min.js",
).replace(/\/\/# sourceMappingURL=.*/g, "");
const license = read("../../node_modules/socket.io-client/LICENSE");
const html = read("index.html").replace(
  /<script src="\/socket.io\/socket.io.js"><\/script>/,
  () => "<script>/*" + license + "*/\n" + js + "\n</script>",
);
if (!html.includes(license)) throw Error("Missing client bundle");
writeFileSync(process.argv[2] || "AgentOS-Connect.html", html);
