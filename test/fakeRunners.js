// Test-only fake Piston (port 5601) and Judge0 (port 5602) servers.
const http = require("http");
const state = { piston: "ok", judge0: "ok", pistonHits: 0, judge0Hits: 0 };
function server(name, port, handler) {
  return http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      state[`${name}Hits`] += 1;
      const mode = state[name];
      if (mode === "down") { res.writeHead(502); return res.end("down"); }
      if (mode === "quota") { res.writeHead(429); return res.end("quota"); }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(handler(JSON.parse(body || "{}"))));
    });
  }).listen(port);
}
server("piston", 5601, (b) => {
  const code = b.files?.[0]?.content || "";
  if (code.includes("COMPILE_ERROR")) return { compile: { code: 1, stderr: "main.cpp:1: error: expected ';'" }, run: {} };
  return { compile: { code: 0 }, run: { code: 0, stdout: `piston:${b.stdin || ""}\n`, stderr: "" } };
});
server("judge0", 5602, (b) => ({ status: { id: 3, description: "Accepted" }, stdout: Buffer.from(`judge0:${Buffer.from(b.stdin || "", "base64").toString()}\n`).toString("base64"), stderr: null, compile_output: null, time: "0.01", memory: 100 }));
module.exports = state;
