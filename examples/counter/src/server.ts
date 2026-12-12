import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { sql } from "drizzle-orm";
import { drizzle } from "@knotplane/drizzle/postgres";
import { dispose, valkey } from "@knotplane/sdk";
import { env } from "../knotplane.generated.js";

const database = drizzle(env.DB);
const cache = await valkey(env.CACHE);
const counterKey = "knotplane-demo:homepage-hits";

await database.execute(sql`
  CREATE TABLE IF NOT EXISTS knotplane_demo_counter (
    id text PRIMARY KEY,
    hits integer NOT NULL DEFAULT 0
  )
`);
await database.execute(sql`
  INSERT INTO knotplane_demo_counter (id, hits)
  VALUES ('homepage', 0)
  ON CONFLICT (id) DO NOTHING
`);

const server = createServer((request, response) => {
  void handle(request, response).catch(() => {
    writeJson(response, 503, { ok: false, error: "Service dependency is unavailable" });
  });
});

server.listen(3000, "0.0.0.0", () => {
  process.stdout.write("Knotplane counter demo listening on :3000\n");
});

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (path === "/health") {
    await database.execute(sql`SELECT 1`);
    await cache.ping();
    writeJson(response, 200, { ok: true, postgres: true, valkey: true });
    return;
  }

  if (path !== "/") {
    writeJson(response, 404, { ok: false, error: "Not found" });
    return;
  }

  const result = await database.transaction(async (transaction) =>
    transaction.execute(sql`
      UPDATE knotplane_demo_counter
      SET hits = hits + 1
      WHERE id = 'homepage'
      RETURNING hits
    `),
  );
  const hits = Number(result.rows[0]?.hits ?? 0);
  await cache.set(counterKey, String(hits));
  writeJson(response, 200, { ok: true, hits, cachedHits: await cache.get(counterKey) });
}

function writeJson(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body) + "\n");
}

async function shutdown(): Promise<void> {
  server.close();
  await dispose();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
