import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.mjs";

const PORT = Number.parseInt(process.env.PORT ?? "4173", 10);
const config = loadConfig();

function listShifts() {
  if (!existsSync(config.runsRoot)) {
    return [];
  }
  return readdirSync(config.runsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const shifts = listShifts();

  if (url.pathname === "/api/shifts") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ shifts }));
    return;
  }

  const reportMatch = /^\/shift\/([^/]+)$/.exec(url.pathname);
  if (reportMatch) {
    const shiftId = reportMatch[1];
    const htmlPath = join(config.runsRoot, shiftId, "morning-report.html");
    if (existsSync(htmlPath)) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(readFileSync(htmlPath, "utf8"));
      return;
    }
  }

  if (url.pathname === "/" && shifts.length > 0) {
    const latestHtml = join(config.runsRoot, shifts[0], "morning-report.html");
    if (existsSync(latestHtml)) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(readFileSync(latestHtml, "utf8"));
      return;
    }
  }

  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!DOCTYPE html><html><body style="font-family:sans-serif;background:#11141d;color:#eef2f8;padding:40px">
    <h1>CapyShift Dashboard</h1>
    <p>No Morning Reports generated yet. Run <code>pnpm run pull-the-plug</code> or <code>pnpm run shift</code>.</p>
  </body></html>`);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`CapyShift Dashboard listening at http://localhost:${PORT}`);
});
