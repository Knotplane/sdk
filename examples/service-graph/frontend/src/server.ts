import { createServer } from "node:http";
import { services } from "../knotplane.generated.js";

const server = createServer((request, response) => {
  void render(request.url ?? "/", response).catch(() => {
    if (response.headersSent) return response.destroy();
    response.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify({ ok: false, error: "Backend is unavailable" }) + "\n");
  });
});

async function render(path: string, response: import("node:http").ServerResponse): Promise<void> {
  if (new URL(path, "http://localhost").pathname === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }) + "\n");
    return;
  }
  const backend = await services.BACKEND.fetch("/health");
  const health = await backend.json() as { ok?: boolean };
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(`<!doctype html><h1>Frontend</h1><p>Backend connected: ${health.ok === true ? "yes" : "no"}</p>`);
}

server.listen(3000, "0.0.0.0");
