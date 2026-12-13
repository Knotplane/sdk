import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import test from "node:test";
import { RPCError, defineRPC, rpcClient, serveRPC } from "../packages/rpc/dist/index.js";

const key = Buffer.alloc(32, 7).toString("base64url");
const auditKey = Buffer.alloc(32, 9).toString("base64url");
const methods = {
  getGuild: { input: ["string"], output: { object: { id: "string", name: "string" } }, timeoutMs: 80, maxConcurrent: 2, routing: ["shard", "route"] },
  getStats: { input: [], output: "number", routing: ["broadcast"] },
  slow: { input: [], output: "string", timeoutMs: 20, maxConcurrent: 1 },
  save: { input: ["string"], output: "boolean", mutation: true, idempotency: "required" },
  badOutput: { input: [], output: "number" }
};

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolve); });
  const { port } = probe.address(); await new Promise((resolve) => probe.close(resolve)); return port;
}
function environment(port, service, provider = false) {
  return JSON.stringify({ environmentId: "env-1", service, ...(provider ? { provider: { port, versions: { v1: methods, v2: methods }, grants: [
    ...["getGuild", "getStats", "slow", "save", "badOutput"].map((method) => ({ caller: "api", alias: "BOT", version: "v1", method, key })),
    { caller: "api", alias: "BOT2", version: "v2", method: "getGuild", key }
  ], auditKey } } : {}), bindings: provider ? {} : {
    BOT: { service: "bot", version: "v1", port, methods, keys: { getGuild: key, getStats: key, slow: key, save: key, badOutput: key } },
    BOT2: { service: "bot", version: "v2", port, methods: { getGuild: methods.getGuild }, keys: { getGuild: key } }
  }});
}
function localTransport(port, captured) {
  return ({ url, headers, body, timeoutMs }) => new Promise((resolve, reject) => {
    captured?.push({ url, headers, body, timeoutMs });
    const req = request(new URL(url.pathname, `http://127.0.0.1:${port}`), { method: "POST", headers, timeout: timeoutMs }, (res) => { const chunks = []; res.on("data", (chunk) => chunks.push(chunk)); res.on("end", () => resolve({ status: res.statusCode ?? 500, body: Buffer.concat(chunks).toString("utf8") })); });
    req.once("error", reject); req.end(body);
  });
}

function resign(captured, overrides = {}) {
  const { body: suppliedBody, ...headerOverrides } = overrides;
  const headers = { ...captured.headers, ...headerOverrides };
  const [, , , version, method] = captured.url.pathname.split("/");
  const body = suppliedBody ?? captured.body;
  const expiresAt = String(headers["x-knotplane-rpc-expires-at"]);
  const canonical = [
    headers["x-knotplane-rpc-environment"], headers["x-knotplane-rpc-caller"],
    headers["x-knotplane-rpc-target"], headers["x-knotplane-rpc-alias"], version, method,
    headers["x-knotplane-rpc-nonce"], expiresAt,
    createHmac("sha256", "").update(body).digest("base64url")
  ].join("\n");
  headers["x-knotplane-rpc-signature"] = createHmac("sha256", Buffer.from(key, "base64url")).update(canonical).digest("base64url");
  headers["content-length"] = String(Buffer.byteLength(body));
  return { ...captured, headers, body };
}
function fresh(captured, body = captured.body, overrides = {}) {
  return resign(captured, {
    body,
    "x-knotplane-rpc-nonce": randomBytes(18).toString("base64url"),
    "x-knotplane-rpc-expires-at": String(Date.now() + 2_000),
    ...overrides
  });
}
function auditPayload(line) {
  const encoded = line.slice("KNOTPLANE_RPC_AUDIT ".length).split(".")[0];
  return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
}

test("RPC runtime parser mirrors Control Plane contract bounds", () => {
  const original = process.env.KNOTPLANE_RPC;
  const minimal = { get: { input: [], output: "null" } };
  const manifest = (bindingMethods, providerVersions, options = {}) => JSON.stringify({
    environmentId: "env-1",
    service: "api",
    bindings: {
      [options.alias ?? "BOT"]: {
        service: "bot", version: options.version ?? "v1", port: options.port ?? 3100, methods: bindingMethods,
        keys: Object.fromEntries(Object.keys(bindingMethods).map((method) => [method, key])),
      },
    },
    ...(providerVersions === undefined ? {} : { provider: { port: options.port ?? 3100, versions: providerVersions, grants: [], auditKey } }),
  });
  const rejects = (bindingMethods, providerVersions, options) => {
    process.env.KNOTPLANE_RPC = manifest(bindingMethods, providerVersions, options);
    assert.throws(() => rpcClient("BOT", { service: "bot", version: "v1", methods: minimal }), (error) => error instanceof RPCError && error.code === "invalid_input");
  };
  try {
    const fields100 = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`field${index}`, "string"]));
    const atLimit = { get: { input: Array.from({ length: 32 }, () => "string"), output: { object: fields100 }, timeoutMs: 10, maxConcurrent: 1, routing: ["shard", "route", "broadcast"] } };
    process.env.KNOTPLANE_RPC = manifest(atLimit);
    assert.doesNotThrow(() => rpcClient("BOT", { service: "bot", version: "v1", methods: atLimit }));
    process.env.KNOTPLANE_RPC = manifest({ get: { input: [], output: "null", timeoutMs: 30_000, maxConcurrent: 100 } }, undefined, { port: 65_535 });
    assert.doesNotThrow(() => rpcClient("BOT", { service: "bot", version: "v1", methods: { get: { input: [], output: "null", timeoutMs: 30_000, maxConcurrent: 100 } } }));
    rejects(minimal, undefined, { port: 1023 });
    rejects(minimal, undefined, { version: "v0" });
    rejects({ get: { input: Array.from({ length: 33 }, () => "string"), output: "null" } });
    rejects({ get: { input: [], output: "null", timeoutMs: 9 } });
    rejects({ get: { input: [], output: "null", timeoutMs: 30_001 } });
    rejects({ get: { input: [], output: "null", maxConcurrent: 0 } });
    rejects({ get: { input: [], output: "null", maxConcurrent: 101 } });
    rejects({ get: { input: [], output: "null", routing: ["shard", "route", "broadcast", "shard"] } });
    rejects({ get: { input: [], output: { object: { _field: "string" } } } });
    rejects({ get: { input: [], output: { object: { ...fields100, field100: "string" } } } });
    rejects({ get: { input: [], output: "null", routing: [] } });
    let tooDeep = "string";
    for (let index = 0; index < 13; index += 1) tooDeep = { array: tooDeep };
    rejects({ get: { input: [], output: tooDeep } });
    rejects(Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`method${index}`, minimal.get])));
    rejects(minimal, Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`v${index + 1}`, minimal])));
    process.env.KNOTPLANE_RPC = JSON.stringify({ environmentId: "env-1", service: "api", bindings: { KNOTPLANE_RPC: { service: "bot", version: "v1", port: 3100, methods: minimal, keys: { get: key } } } });
    assert.throws(() => rpcClient("BOT", { service: "bot", version: "v1", methods: minimal }), (error) => error instanceof RPCError && error.code === "invalid_input");
  } finally {
    original === undefined ? delete process.env.KNOTPLANE_RPC : process.env.KNOTPLANE_RPC = original;
  }
});

test("RPC receiver authenticates signed private HTTP and retains active work after timeout", async () => {
  const original = process.env.KNOTPLANE_RPC; const port = await freePort(); const audits = []; const priorInfo = console.info; let slowDone = false;
  try {
    process.env.KNOTPLANE_RPC = environment(port, "bot", true); console.info = (...args) => audits.push(args.join(" "));
    const server = await serveRPC(defineRPC({
      getGuild: async (id) => ({ id, name: "Knotplane" }),
      getStats: async () => ({ outcome: "partial", partial: true, results: [4], unavailable: 1 }),
      slow: async () => { await new Promise((resolve) => setTimeout(resolve, 45)); slowDone = true; return "done"; },
      save: async () => { await new Promise((resolve) => setTimeout(resolve, 25)); return true; },
      badOutput: async () => "not-a-number"
    }), {
      host: "127.0.0.1",
      router: async ({ method }) => {
        if (method === "getStats") return { outcome: "partial", partial: true, results: [4], unavailable: 1 };
        throw new Error("unexpected router method");
      }
    });
    try {
      process.env.KNOTPLANE_RPC = environment(port, "api"); const captured = []; const transport = localTransport(port, captured);
      const client = rpcClient("BOT", { service: "bot", version: "v1", methods }, { transport });
      assert.throws(() => rpcClient("BOT", { service: "bot", version: "v1", methods: { getGuild: { ...methods.getGuild, output: "string" } } }, { transport }), /contract/);
      assert.deepEqual(await client.getGuild("guild-secret-value"), { id: "guild-secret-value", name: "Knotplane" });
      assert.equal((await localTransport(port)(captured[0])).status, 401);
      await assert.rejects(() => client.getGuild("one", "too-many"), (error) => error instanceof RPCError && error.code === "invalid_input");
      assert.equal((await localTransport(port)(fresh(captured[0], JSON.stringify({ args: [1] })))).status, 400);
      assert.equal((await localTransport(port)(fresh(captured[0], captured[0].body, { "x-knotplane-rpc-expires-at": String(Date.now() - 1) }))).status, 401);
      assert.equal((await localTransport(port)(fresh(captured[0], captured[0].body, { "x-knotplane-rpc-environment": "other-env" }))).status, 403);
      const invalidSignature = fresh(captured[0]);
      invalidSignature.headers["x-knotplane-rpc-signature"] = "invalid";
      assert.equal((await localTransport(port)(invalidSignature)).status, 403);
      const missingMethod = { ...captured[0], url: new URL("/_knotplane/rpc/v1/notDeclared", captured[0].url) };
      assert.equal((await localTransport(port)(fresh(missingMethod))).status, 404);
      assert.deepEqual(await client.broadcast().getStats(), { outcome: "partial", partial: true, results: [4], unavailable: 1 });
      await assert.rejects(() => client.badOutput(), (error) => error instanceof RPCError && error.code === "invalid_output");
      await assert.rejects(() => client.save("x"), (error) => error instanceof RPCError && error.code === "invalid_input");
      const saving = client.withIdempotencyKey("save-1").save("x");
      await assert.rejects(() => client.withIdempotencyKey("save-1").save("x"), (error) => error instanceof RPCError && error.status === 409);
      assert.equal(await saving, true);
      await assert.rejects(() => client.withIdempotencyKey("save-1").save("x"), (error) => error instanceof RPCError && error.status === 409);
      await assert.rejects(() => client.slow(), (error) => error instanceof RPCError && error.code === "timeout");
      await assert.rejects(() => client.slow(), (error) => error instanceof RPCError && error.code === "saturated");
      await new Promise((resolve) => setTimeout(resolve, 50)); assert.equal(slowDone, true);
      const wrongTarget = { ...captured[1], headers: { ...captured[1].headers, "x-knotplane-rpc-target": "other" } };
      assert.equal((await localTransport(port)(wrongTarget)).status, 403);
      const v2 = rpcClient("BOT2", { service: "bot", version: "v2", methods: { getGuild: methods.getGuild } }, { transport }); assert.equal((await v2.getGuild("v2")).id, "v2");
      assert.ok(audits.some((line) => line.startsWith("KNOTPLANE_RPC_AUDIT ")));
      const audit = audits.map(auditPayload);
      const successfulGetGuild = audit.find((entry) => entry.outcome === "ok" && entry.method === "getGuild");
      assert.ok(successfulGetGuild);
      assert.deepEqual(Object.keys(successfulGetGuild).sort(), ["at", "caller", "durationMs", "environmentId", "id", "method", "outcome", "target", "version"]);
      assert.deepEqual({ environmentId: successfulGetGuild.environmentId, caller: successfulGetGuild.caller, target: successfulGetGuild.target, version: successfulGetGuild.version, method: successfulGetGuild.method, outcome: successfulGetGuild.outcome }, { environmentId: "env-1", caller: "api", target: "bot", version: "v1", method: "getGuild", outcome: "ok" });
      const denied = audit.find((entry) => entry.outcome === "denied" && entry.caller === "unknown");
      assert.deepEqual({ caller: denied.caller, target: denied.target, environmentId: denied.environmentId }, { caller: "unknown", target: "bot", environmentId: "env-1" });
      assert.equal(JSON.stringify(audit).includes(key) || JSON.stringify(audit).includes("guild-secret-value"), false);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  } finally { console.info = priorInfo; original === undefined ? delete process.env.KNOTPLANE_RPC : process.env.KNOTPLANE_RPC = original; }
});

test("explicit shard, route, and broadcast calls reject without a registered adapter", async () => {
  const original = process.env.KNOTPLANE_RPC; const priorInfo = console.info; const port = await freePort(); let called = 0;
  try {
    process.env.KNOTPLANE_RPC = environment(port, "bot", true);
    console.info = () => undefined;
    const server = await serveRPC(defineRPC({
      getGuild: async (id) => { called += 1; return { id, name: "wrong-target" }; },
      getStats: async () => { called += 1; return 1; },
      slow: async () => "done", save: async () => true, badOutput: async () => 1
    }), { host: "127.0.0.1" });
    try {
      process.env.KNOTPLANE_RPC = environment(port, "api");
      const client = rpcClient("BOT", { service: "bot", version: "v1", methods }, { transport: localTransport(port) });
      await assert.rejects(() => client.shard(0).getGuild("guild-1"), (error) => error instanceof RPCError && error.code === "unavailable");
      await assert.rejects(() => client.route("guild-1").getGuild("guild-1"), (error) => error instanceof RPCError && error.code === "unavailable");
      await assert.rejects(() => client.broadcast().getStats(), (error) => error instanceof RPCError && error.code === "unavailable");
      assert.equal(called, 0);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  } finally {
    console.info = priorInfo;
    original === undefined ? delete process.env.KNOTPLANE_RPC : process.env.KNOTPLANE_RPC = original;
  }
});
