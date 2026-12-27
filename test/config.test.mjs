import assert from "node:assert/strict";
import test from "node:test";
import { defineProject, validateProject } from "../packages/config/dist/index.js";
import { bindings, ControlClient, privateService, privateServiceOrigin, service, serviceOrigin } from "../packages/sdk/dist/index.js";

test("defineProject keeps a valid typed configuration", () => {
  const project = defineProject({
    name: "sample",
    environment: "production",
    resources: { DB: { type: "postgresql", name: "db" }, CACHE: { type: "valkey", name: "cache" } },
    services: { api: { kind: "web", image: "api:local", port: 3000, bindings: { DB: "DB", CACHE: "CACHE" } } }
  });
  assert.equal(project.services.api.bindings.DB, "DB");
  assert.equal(project.resources.DB.name, "db");
});

test("configuration refuses unsafe deployment definitions", () => {
  assert.throws(() => validateProject({ name: "sample", services: { api: { image: "bad tag with spaces" } } }));
  assert.throws(() => validateProject({ name: "sample", services: { api: { kind: "web", image: "api:local" } } }));
  assert.throws(() => validateProject({ name: "sample", resources: { DB: { type: "postgresql", name: "UPPER" } }, services: { api: { image: "api:local" } } }));
});

test("configuration supports managed MySQL-compatible bindings and bounded jobs", () => {
  assert.doesNotThrow(() => validateProject({
    name: "data-jobs",
    resources: { MYSQL: { type: "mysql" }, MARIA: { type: "mariadb" } },
    services: { maintenance: { kind: "job", image: "jobs:local", command: ["node", "cleanup.mjs"], bindings: { MYSQL: "MYSQL", MARIA: "MARIA" }, volumes: [{ name: "state", mountPath: "/var/lib/state" }] } },
  }));
  for (const service of [
    { kind: "job", image: "jobs:local" },
    { kind: "job", image: "jobs:local", command: [], port: 3000 },
    { kind: "job", image: "jobs:local", command: ["node", "task.mjs"], preDeploy: ["node", "prepare.mjs"] },
    { kind: "job", image: "jobs:local", command: ["node", "task.mjs"], rpc: { port: 3100, versions: { v1: { get: { input: [], output: "null" } } } } },
    { kind: "job", image: "jobs:local", command: ["node", "task.mjs"], volumes: [{ name: "state", mountPath: "/var//lib" }] },
  ]) assert.throws(() => validateProject({ name: "data-jobs", services: { maintenance: service } }));
});

test("configuration retains legacy service display names while links require a DNS-safe target", () => {
  assert.doesNotThrow(() => validateProject({
    name: "legacy",
    services: {
      "Web API v2": { kind: "web", image: "api:local", port: 3000 },
      "worker.process": { image: "worker:local" }
    }
  }));
  assert.throws(() => validateProject({
    name: "legacy",
    services: {
      "Web API v2": { kind: "web", image: "api:local", port: 3000 },
      client: { kind: "web", image: "client:local", port: 3000, bindings: { API: { service: "Web API v2" } } }
    }
  }), /invalid service binding/);
  assert.throws(() => validateProject(JSON.parse('{"name":"unsafe","services":{"__proto__":{"image":"api:local"}}}')), /Service name/);
});

test("configuration applies Control Plane constraints before any resource is created", () => {
  const base = { name: "sample", resources: { DB: { type: "postgresql" } }, services: { api: { image: "api:local" } } };
  const rejects = [
    { ...base, resources: { DB: { type: "postgresql", name: "1db" } } },
    { ...base, resources: { DB: { type: "postgresql" }, db: { type: "valkey" } } },
    { ...base, services: { api: { image: "api:local", bindings: { db: "DB" } } } },
    { ...base, services: { api: { image: "api:local", variables: { KNOTPLANE_BINDINGS: "reserved" } } } },
    { ...base, services: { api: { image: "api:local", variables: { DB: "overlap" }, bindings: { DB: "DB" } } } },
    { ...base, services: { api: { image: "api:local", variables: { TOKEN: "x".repeat(8193) } } } },
    { ...base, services: { api: { image: "Repository:latest" } } },
    { ...base, services: { api: { image: 123, git: { url: "https://example.com/repo.git" } } } },
    { ...base, services: { api: { git: { url: "https://user:password@example.com/repo.git" } } } },
    { ...base, services: { api: { git: { url: "https://example.com/repo.git?branch=main" } } } },
    { ...base, services: { api: { git: { url: "https://example.com/repo.git", ref: "main..old" } } } },
    { ...base, services: { api: { git: { url: "https://example.com/repo.git", ref: "release//candidate" } } } },
    { ...base, services: { api: { git: { url: "https://example.com/repo.git", subdirectory: "apps..api" } } } },
    { ...base, services: { api: { git: { url: "https://example.com/repo.git", subdirectory: "/apps" } } } },
    { ...base, services: { api: { kind: "web", image: "api:local", port: 3000, domains: ["localhost"] } } },
    { ...base, services: { api: { kind: "web", image: "api:local", port: 3000, domains: ["app.example.com", "APP.EXAMPLE.COM"] } } },
    { ...base, services: { api: { image: "api:local", limits: { cpu: 65 } } } },
    { ...base, services: { api: { image: "api:local", limits: { memoryMB: 15 } } } },
    { ...base, services: { api: { image: "api:local", limits: { pids: 15 } } } }
  ];
  for (const configuration of rejects) assert.throws(() => validateProject(configuration));
  assert.doesNotThrow(() => validateProject({
    name: "sample",
    resources: { DB: { type: "postgresql" }, cache: { type: "valkey" } },
    services: { api: { kind: "web", image: "api:local", port: 3000, domains: ["api.example.com"], bindings: { DB: "DB", CACHE: "cache" }, variables: { TOKEN: "safe" }, limits: { cpu: 0.5, memoryMB: 16, pids: 16 } } }
  }));
  assert.doesNotThrow(() => validateProject({
    name: "sample",
    services: {
      tagged: { image: "registry.example/team/api:build_42" },
      digest: { image: `registry.example/team/api@sha256:${"a".repeat(64)}` },
      source: { git: { url: "https://example.com/repo.git", ref: "main", subdirectory: "apps/api" } }
    }
  }));
});

test("configuration validates one pre-deploy argv without allowing shell-shaped input", () => {
  const base = { name: "sample", services: { api: { kind: "web", image: "api:local", port: 3000, preDeploy: ["node", "scripts/migrate.mjs"] } } };
  assert.doesNotThrow(() => validateProject(base));
  assert.doesNotThrow(() => validateProject({ ...base, services: { api: { ...base.services.api, preDeploy: [] } } }));
  const invalid = [
    { ...base, services: { api: { ...base.services.api, preDeploy: ["   "] } } },
    { ...base, services: { api: { ...base.services.api, preDeploy: [["node", "nested-array-is-not-an-argv"]] } } },
    { ...base, services: { api: { ...base.services.api, preDeploy: ["node", ""] } } },
    { ...base, services: { api: { ...base.services.api, preDeploy: ["sh\n-c", "echo unsafe"] } } },
    { ...base, services: { api: { ...base.services.api, preDeploy: ["node", "x".repeat(1025)] } } },
    { ...base, services: { api: { ...base.services.api, preDeploy: Array.from({ length: 65 }, () => "node") } } },
    { ...base, services: { api: { ...base.services.api, preDeploy: ["node", "x".repeat(8192)] } } }
  ];
  for (const project of invalid) assert.throws(() => validateProject(project), /preDeploy/);
});

test("configuration accepts named persistent volumes and rejects unsafe or colliding mounts", () => {
  const base = { name: "volumes", services: { api: { kind: "web", image: "api:local", port: 3000, volumes: [{ name: "uploads", mountPath: "/srv/uploads" }, { name: "read-cache", mountPath: "/srv/cache", readOnly: true }] } } };
  assert.doesNotThrow(() => validateProject(base));
  for (const volumes of [
    [{ name: "UPPER", mountPath: "/srv/uploads" }],
    [{ name: "uploads", mountPath: "relative" }],
    [{ name: "uploads", mountPath: "/" }],
    [{ name: "uploads", mountPath: "/srv/uploads" }, { name: "uploads", mountPath: "/srv/other" }],
    [{ name: "uploads", mountPath: "/srv/uploads" }, { name: "other", mountPath: "/srv/uploads" }],
  ]) assert.throws(() => validateProject({ ...base, services: { api: { ...base.services.api, volumes } } }), /volume/);
});

test("configuration validates service links while allowing an explicit private service cycle", () => {
  const project = {
    name: "graph",
    resources: { DB: { type: "postgresql" }, CACHE: { type: "valkey" } },
    services: {
      backend: { kind: "web", image: "api:local", port: 3000, bindings: { DB: "DB", CACHE: "CACHE" } },
      frontend: { kind: "web", image: "web:local", port: 3000, bindings: { BACKEND: { service: "backend" } } }
    }
  };
  assert.doesNotThrow(() => validateProject(project));
  assert.throws(() => validateProject({ ...project, services: { ...project.services, frontend: { ...project.services.frontend, bindings: { BACKEND: { service: "missing" } } } } }), /invalid service target/);
  assert.doesNotThrow(() => validateProject({ ...project, services: { ...project.services, backend: { ...project.services.backend, bindings: { FRONTEND: { service: "frontend" } } } } }));
  assert.throws(() => validateProject({ ...project, services: { ...project.services, frontend: { ...project.services.frontend, bindings: { BACKEND: { service: "BackEnd" } } } } }), /invalid service binding/);
});

test("configuration validates versioned RPC providers and binds only declared methods", () => {
  const project = {
    name: "rpc-graph",
    services: {
      bot: {
        image: "bot:local",
        rpc: {
          port: 3100,
          versions: {
            v1: {
              getGuild: { input: ["string"], output: { nullable: { object: { id: "string", name: "string" } } }, routing: ["route"] },
              getStats: { input: [], output: { object: { guilds: "number" } }, routing: ["shard", "broadcast"] },
            },
          },
        },
      },
      api: { kind: "web", image: "api:local", port: 3000, rpcBindings: { BOT: { service: "bot", version: "v1", methods: ["getGuild", "getStats"] } } },
    },
  };
  assert.doesNotThrow(() => validateProject(project));
  assert.throws(() => validateProject({ ...project, services: { ...project.services, api: { ...project.services.api, rpcBindings: { BOT: { service: "bot", version: "v1", methods: ["missing"] } } } } }), /unavailable contract method/);
  assert.throws(() => validateProject({ ...project, services: { ...project.services, bot: { ...project.services.bot, rpc: { ...project.services.bot.rpc, port: 80 } } } }), /RPC port/);
  assert.throws(() => validateProject({ ...project, services: { ...project.services, bot: { ...project.services.bot, rpc: { ...project.services.bot.rpc, versions: { v1: { then: { input: [], output: "null" } } } } } } }), /RPC method/);
  assert.throws(() => validateProject({ ...project, services: { ...project.services, api: { ...project.services.api, variables: { BOT: "collision" } } } }), /HTTP and RPC binding|reuse/);
  assert.throws(() => validateProject({ ...project, services: { ...project.services, bot: { ...project.services.bot, rpc: { ...project.services.bot.rpc, versions: { v1: { mutate: { input: [], output: "null", mutation: true, routing: ["broadcast"] } } } } } } }), /mutation/);
});

test("configuration mirrors Core RPC contract boundaries", () => {
  const simpleMethod = { input: [], output: "null" };
  const fields = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`field${index}`, "string"]));
  const methods = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`method${index}`, index === 0 ? { input: Array.from({ length: 32 }, () => "string"), output: { object: fields } } : simpleMethod]));
  const project = {
    name: "rpc-boundaries",
    services: {
      bot: { image: "bot:local", rpc: { port: 3100, versions: { v1: methods } } },
      api: { kind: "web", image: "api:local", port: 3000, rpcBindings: { BOT: { service: "bot", version: "v1", methods: Object.keys(methods) } } },
    },
  };
  assert.doesNotThrow(() => validateProject(project));
  const versions100 = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`v${index + 1}`, { get: simpleMethod }]));
  assert.doesNotThrow(() => validateProject({ name: "versions", services: { bot: { image: "bot:local", rpc: { port: 3100, versions: versions100 } } } }));
  const fields101 = { ...fields, field100: "string" };
  const versions101 = { ...versions100, v101: { get: simpleMethod } };
  const methods101 = { ...methods, method100: simpleMethod };
  let tooDeep = "string";
  for (let index = 0; index < 13; index += 1) tooDeep = { array: tooDeep };
  const replaceBot = (rpc) => ({ ...project, services: { ...project.services, bot: { ...project.services.bot, rpc }, api: { ...project.services.api, rpcBindings: { BOT: { service: "bot", version: "v1", methods: ["get"] } } } } });
  const bounded = (overrides) => replaceBot({ port: 1024, versions: { v1: { get: { input: [], output: "null", timeoutMs: 10, maxConcurrent: 1, routing: ["shard", "route", "broadcast"], ...overrides } } } });
  assert.doesNotThrow(() => validateProject(bounded({ timeoutMs: 30_000, maxConcurrent: 100 })));
  assert.doesNotThrow(() => validateProject(replaceBot({ port: 65_535, versions: { v1: { get: simpleMethod } } })));
  assert.throws(() => validateProject(replaceBot({ port: 1023, versions: { v1: { get: simpleMethod } } })), /RPC port/);
  assert.throws(() => validateProject(replaceBot({ port: 65_536, versions: { v1: { get: simpleMethod } } })), /RPC port/);
  assert.throws(() => validateProject(bounded({ timeoutMs: 9 })), /timeoutMs/);
  assert.throws(() => validateProject(bounded({ timeoutMs: 30_001 })), /timeoutMs/);
  assert.throws(() => validateProject(bounded({ maxConcurrent: 0 })), /maxConcurrent/);
  assert.throws(() => validateProject(bounded({ maxConcurrent: 101 })), /maxConcurrent/);
  assert.throws(() => validateProject(bounded({ routing: ["shard", "route", "broadcast", "shard"] })), /routing/);
  assert.throws(() => validateProject(replaceBot({ port: 3100, versions: { v0: { get: simpleMethod } } })), /RPC version/);
  assert.throws(() => validateProject(replaceBot({ port: 3100, versions: { v1: { get: { input: Array.from({ length: 33 }, () => "string"), output: "null" } } } })), /input/);
  assert.throws(() => validateProject(replaceBot({ port: 3100, versions: { v1: { get: { input: [], output: { object: { _field: "string" } } } } } })), /object/);
  assert.throws(() => validateProject(replaceBot({ port: 3100, versions: { v1: { get: { input: [], output: { object: fields101 } } } } })), /object/);
  assert.throws(() => validateProject(replaceBot({ port: 3100, versions: { v1: { get: { input: [], output: tooDeep } } } })), /nested too deeply/);
  assert.throws(() => validateProject(replaceBot({ port: 3100, versions: { v1: { get: { input: [], output: "null", routing: [] } } } })), /routing/);
  assert.throws(() => validateProject(replaceBot({ port: 3100, versions: { v1: methods101 } })), /methods/);
  assert.throws(() => validateProject({ name: "versions", services: { bot: { image: "bot:local", rpc: { port: 3100, versions: versions101 } } } }), /versions/);
  assert.throws(() => validateProject({ ...project, services: { ...project.services, api: { ...project.services.api, rpcBindings: { BOT: { service: "bot", version: "v1", methods: [...Object.keys(methods), "extra"] } } } } }), /RPC bindings/);
  assert.doesNotThrow(() => validateProject({ name: "self", services: { bot: { image: "bot:local", rpc: { port: 3100, versions: { v1: { get: simpleMethod } } }, rpcBindings: { SELF: { service: "bot", version: "v1", methods: ["get"] } } } } }));
  assert.throws(() => validateProject({ name: "caller", services: { bot: { image: "bot:local", rpc: { port: 3100, versions: { v1: { get: simpleMethod } } } }, "Cube Bot": { image: "client:local", rpcBindings: { BOT: { service: "bot", version: "v1", methods: ["get"] } } } } }), /DNS-safe service name/);
  assert.doesNotThrow(() => validateProject({ name: "http-only", services: { api: { kind: "web", image: "api:local", port: 3000 } } }));
});

test("configuration accepts a control-plane DNS name that starts with a digit", () => {
  assert.doesNotThrow(() => validateProject({
    name: "graph",
    services: {
      "1backend": { kind: "web", image: "api:local", port: 3000 },
      frontend: { kind: "web", image: "web:local", port: 3000, bindings: { BACKEND: { service: "1backend" } } }
    }
  }));
});

test("private service helper derives a same-environment URL without a binding", async () => {
  assert.equal(privateServiceOrigin("backend", 3000), "http://backend.knotplane.internal:3000");
  assert.equal(privateServiceOrigin("1backend", 3000), "http://1backend.knotplane.internal:3000");
  assert.throws(() => privateServiceOrigin("BackEnd", 3000), /lowercase DNS/);
  assert.throws(() => privateServiceOrigin("backend", 0), /between 1 and 65535/);
  const originalFetch = globalThis.fetch;
  let called = "";
  globalThis.fetch = async (input) => { called = String(input); return new Response("ok"); };
  try {
    await privateService("backend", 3000).fetch("/health");
    assert.equal(called, "http://backend.knotplane.internal:3000/health");
  } finally { globalThis.fetch = originalFetch; }
});

test("binding runtime validates the manifest and URLs", () => {
  const env = bindings({ DB: "postgresql", CACHE: "valkey" }, {
    KNOTPLANE_BINDINGS: JSON.stringify({ DB: "postgresql", CACHE: "valkey" }),
    DB: "postgresql://app:pass@db:5432/app",
    CACHE: "redis://:pass@cache:6379/0"
  });
  assert.equal(env.DB.startsWith("postgresql://"), true);
  assert.throws(() => bindings({ DB: "postgresql" }, { KNOTPLANE_BINDINGS: "{}", DB: "postgresql://db/app" }));
});

test("service helper only calls the declared internal service with a relative path", async () => {
  assert.equal(serviceOrigin("http://backend.knotplane.internal:3000", "BACKEND"), "http://backend.knotplane.internal:3000");
  assert.throws(() => serviceOrigin("https://example.com", "BACKEND"), /internal HTTP/);
  assert.throws(() => serviceOrigin("http://backend.knotplane.internal:3000/private", "BACKEND"), /internal HTTP/);
  const originalFetch = globalThis.fetch;
  let called = "";
  globalThis.fetch = async (input, init) => {
    called = String(input);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), null);
    assert.equal(headers.get("cookie"), null);
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "error");
    return new Response("ok");
  };
  try {
    await service("http://backend.knotplane.internal:3000").fetch("/users", { headers: { authorization: "no", cookie: "no" }, redirect: "follow" });
    assert.equal(called, "http://backend.knotplane.internal:3000/users");
    await assert.rejects(service("http://backend.knotplane.internal:3000").fetch("https://example.com"), /relative path/);
    await assert.rejects(service("http://backend.knotplane.internal:3000").fetch("//example.com"), /relative path/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("logout accepts a successful empty response and clears the stored session", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    assert.match(String(input), /\/api\/v1\/logout$/);
    assert.equal(options?.method, "POST");
    return new Response(null, { status: 204 });
  };
  const saved = [];
  const client = new ControlClient("http://control.test/api/v1", {
    async load() { return "kp_session=existing"; },
    async save(value) { saved.push(value); }
  });
  try {
    await client.restoreSession();
    await client.logout();
    assert.deepEqual(saved, [null]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ControlClient keeps team credentials session-only and calls owner observability routes", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const saved = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input)), path = url.pathname;
    calls.push({ path, search: url.search, method: options.method, body: options.body, headers: new Headers(options.headers) });
    if (path.endsWith("/team/login") || path.endsWith("/team/invitations/redeem")) return new Response(null, { headers: { "set-cookie": "kp_session=team-session; HttpOnly; Path=/" } });
    if (path.endsWith("/team")) return Response.json({ members: [], invitations: [] });
    if (path.endsWith("/team/invitations")) return Response.json({ invitation: { id: "invite", email: "dev@example.test", role: "developer" }, token: "invite-once" });
    if (path.endsWith("/observability/metrics")) return new Response("knotplane_up 1\n", { headers: { "content-type": "text/plain" } });
    if (path.endsWith("/observability/audit")) return Response.json({ events: [{ id: "audit", actor: "owner", action: "test", targetId: null, createdAt: 1 }] });
    if (path.endsWith("/observability/metrics/export")) return Response.json({ exported: 3 });
    return Response.json({ ok: true });
  };
  try {
    const client = new ControlClient("https://control.test/api/v1", { async load() { return null; }, async save(value) { saved.push(value); } });
    await client.loginTeam("dev@example.test", "password");
    await client.redeemTeamInvitation("invite-once", "new-password", "Dev");
    assert.deepEqual(await client.team(), { members: [], invitations: [] });
    const invitation = await client.inviteTeamMember({ email: "dev@example.test", role: "developer" });
    assert.equal(invitation.token, "invite-once");
    await client.deleteTeamInvitation("invite");
    await client.deleteTeamMember("member", { projectId: "project" });
    await client.deleteTeamMember("member", { projectId: "project", environmentId: "environment" });
    await assert.rejects(() => client.deleteTeamMember("member", { projectId: "" }), /project scope/);
    assert.equal(await client.metrics(), "knotplane_up 1\n");
    assert.deepEqual(await client.audit(10), { events: [{ id: "audit", actor: "owner", action: "test", targetId: null, createdAt: 1 }] });
    await assert.rejects(() => client.audit(0), /Audit limit/);
    assert.deepEqual(await client.exportOtlpMetrics(), { exported: 3 });
    assert.deepEqual(saved, ["kp_session=team-session", "kp_session=team-session"]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/team/login", "/api/v1/team/invitations/redeem", "/api/v1/team", "/api/v1/team/invitations", "/api/v1/team/invitations/invite", "/api/v1/team/members/member", "/api/v1/team/members/member", "/api/v1/observability/metrics", "/api/v1/observability/audit", "/api/v1/observability/metrics/export"]);
    assert.equal(calls[8].search, "?limit=10");
    assert.deepEqual(JSON.parse(calls[5].body), { projectId: "project" });
    assert.deepEqual(JSON.parse(calls[6].body), { projectId: "project", environmentId: "environment" });
    assert.equal(calls[3].headers.get("origin"), "https://control.test");
    assert.equal(calls[7].headers.get("origin"), null);
  } finally { globalThis.fetch = originalFetch; }
});

test("ControlClient registers releases and uploads source maps through a signed-in management session", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    calls.push({ path: new URL(String(input)).pathname, body: JSON.parse(options.body), headers: new Headers(options.headers) });
    if (String(input).endsWith("/releases")) return Response.json({ id: "release_1", projectId: "project_1", version: "2026.12.27", commitSha: "a".repeat(40) });
    return Response.json({ id: "map_1" });
  };
  try {
    const client = new ControlClient("https://control.test/api/v1");
    const release = await client.createObservabilityRelease("project_1", { version: "2026.12.27", commitSha: "a".repeat(40), repository: "Knotplane/core", pullNumber: 7 });
    assert.equal(release.id, "release_1");
    assert.deepEqual(await client.uploadObservabilitySourceMap("project_1", { releaseId: "release_1", artifact: "assets/app.js", content: "{}" }), { id: "map_1" });
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/observability/projects/project_1/releases", "/api/v1/observability/projects/project_1/source-maps"]);
    assert.equal(calls.every((call) => call.headers.get("origin") === "https://control.test"), true);
    await assert.rejects(() => client.createObservabilityRelease("project_1", { version: "bad", commitSha: "short" }), /commit SHA/);
    await assert.rejects(() => client.uploadObservabilitySourceMap("project_1", { releaseId: "release_1", artifact: "app.js", content: "x".repeat(5 * 1024 * 1024 + 1) }), /source map/);
  } finally { globalThis.fetch = originalFetch; }
});

test("ControlClient uses bounded argv and short-lived grants for service diagnosis", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, body: options.body, headers: new Headers(options.headers) });
    if (path.endsWith("/console")) return Response.json({ exitCode: 0, output: "v22\n", truncated: false });
    return Response.json({ host: "127.0.0.1", port: 4322, token: "not-logged", expiresAt: 1, servicePort: 3000, protocol: "knotplane-tunnel/1" });
  };
  try {
    const client = new ControlClient("https://control.test/api/v1");
    assert.deepEqual(await client.serviceConsole("service", ["node", "--version"]), { exitCode: 0, output: "v22\n", truncated: false });
    assert.equal((await client.createServiceTunnel("service", { port: 3000, ttlMs: 30_000 })).host, "127.0.0.1");
    await assert.rejects(() => client.serviceConsole("service", ["node\nunsafe"]), /safe non-empty argv/);
    await assert.rejects(() => client.createServiceTunnel("service", { port: 0 }), /options are invalid/);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/services/service/console", "/api/v1/services/service/tunnel"]);
    assert.deepEqual(JSON.parse(calls[0].body), { command: ["node", "--version"] });
    assert.equal(calls[0].headers.get("origin"), "https://control.test");
  } finally { globalThis.fetch = originalFetch; }
});

test("ControlClient sends staged deployment, preview, and Git requests to the P1 API", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options) => {
    calls.push({ input: String(input), method: options?.method, body: options?.body });
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/previews")) return Response.json({ environment: { id: "preview", projectId: "project", name: "pr-1", preview: true }, change: { id: "change", environmentId: "preview", status: "applying", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] } });
    if (path.includes("/git/connections")) return Response.json({ id: "connection", serviceId: "service", repositoryId: 1, repository: "owner/repo", branch: "main", autoDeploy: true, previews: true, webhookPath: "/webhook" });
    return Response.json({ id: "change", environmentId: "environment", status: "awaiting_approval", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
  };
  const client = new ControlClient("http://control.test/api/v1");
  try {
    await client.planChange({ environmentId: "environment", resources: [{ name: "db", type: "postgresql" }] });
    await client.planSelectedEnvironmentSync({ environmentId: "environment", sourceEnvironmentId: "staging", selection: { services: ["api"], resources: ["db"] } });
    await client.actOnChange("change", "approve", "hash");
    await client.createPreview("environment", "pr-1", 24);
    await client.createGitConnection({ serviceId: "service", repositoryId: 1, branch: "main", secret: "never-logged", autoDeploy: true, previews: true });
    await client.disconnectGitConnection("connection");
    await client.setGitWatchPaths("11111111-1111-4111-8111-111111111111", ["apps/web", "package-lock.json"]);
    assert.deepEqual(calls.map((call) => new URL(call.input).pathname), [
      "/api/v1/changes", "/api/v1/changes/sync", "/api/v1/changes/change/approve", "/api/v1/previews", "/api/v1/git/connections", "/api/v1/git/connections/connection/disconnect", "/api/v1/git/connections/11111111-1111-4111-8111-111111111111/watch-paths"
    ]);
    assert.deepEqual(JSON.parse(calls[1].body), { environmentId: "environment", sourceEnvironmentId: "staging", selection: { services: ["api"], resources: ["db"] } });
    assert.equal(JSON.parse(calls[2].body).specHash, "hash");
    assert.equal(JSON.parse(calls[3].body).ttlHours, 24);
    assert.deepEqual(JSON.parse(calls[6].body), { watchPaths: ["apps/web", "package-lock.json"] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ControlClient reads shared variable metadata and sends write-only scoped updates", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    calls.push({ path: new URL(String(input)).pathname, method: options.method, body: options.body, headers: new Headers(options.headers) });
    return Response.json({ names: ["API_TOKEN"], version: "version-2" });
  };
  try {
    const client = new ControlClient("https://control.test/api/v1");
    assert.deepEqual(await client.sharedVariables("projects", "project"), { names: ["API_TOKEN"], version: "version-2" });
    assert.deepEqual(await client.updateSharedVariables("environments", "environment", { version: "version-2", set: { API_TOKEN: "never-returned" }, unset: ["OLD_TOKEN"] }), { names: ["API_TOKEN"], version: "version-2" });
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/projects/project/variables", "/api/v1/environments/environment/variables"]);
    assert.deepEqual(JSON.parse(calls[1].body), { version: "version-2", set: { API_TOKEN: "never-returned" }, unset: ["OLD_TOKEN"] });
    assert.equal(calls[1].headers.get("origin"), "https://control.test");
  } finally { globalThis.fetch = originalFetch; }
});

test("ControlClient lists GitHub App repositories and sends the Control origin for App writes", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    calls.push({ input: String(input), method: options.method, body: options.body, headers: new Headers(options.headers) });
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/github-app/repositories")) return Response.json({ repositories: [{ installationId: 9, repositoryId: 42, repository: "Knotplane/Core", defaultBranch: "main", private: true }] });
    if (path.endsWith("/github-app/connections")) return Response.json({ id: "connection", serviceId: "service", repositoryId: 42, repository: "Knotplane/Core", branch: "main", installationId: 9, autoDeploy: true, previews: true, webhookPath: "/api/v1/webhooks/github-app" });
    if (path.endsWith("/github-app/import")) return Response.json({ change: { id: "change", environmentId: "environment", status: "validated", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] }, repository: "Knotplane/Core", branch: "main", sha: "a".repeat(40), serviceId: "service" });
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    const client = new ControlClient("https://control.example.test/api/v1");
    assert.deepEqual(await client.githubAppRepositories(), [{ installationId: 9, repositoryId: 42, repository: "Knotplane/Core", defaultBranch: "main", private: true }]);
    await client.createGitHubAppConnection({ serviceId: "service", installationId: 9, repositoryId: 42, branch: "main", autoDeploy: true, previews: true });
    await client.importGitHubAppRepository({ environmentId: "environment", installationId: 9, repositoryId: 42, name: "api", kind: "web", port: 3000, autoDeploy: true, previews: true });
    assert.deepEqual(calls.map((call) => new URL(call.input).pathname), ["/api/v1/github-app/repositories", "/api/v1/github-app/connections", "/api/v1/github-app/import"]);
    assert.equal(calls[0].headers.get("origin"), null);
    assert.equal(calls[1].headers.get("origin"), "https://control.example.test");
    assert.equal(calls[2].headers.get("origin"), "https://control.example.test");
    assert.equal("secret" in JSON.parse(calls[1].body), false);
    assert.equal("secret" in JSON.parse(calls[2].body), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("ControlClient rejects malformed GitHub App repository lists before exposing them", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ repositories: [{ installationId: 1, repositoryId: 2, repository: "not-a-repository", defaultBranch: "main", private: true }] });
  try {
    await assert.rejects(() => new ControlClient("https://control.example.test/api/v1").githubAppRepositories(), /invalid GitHub App repository/);
  } finally { globalThis.fetch = originalFetch; }
});

test("ControlClient plans RPC declarations and reads redacted receiver usage", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, method: options?.method, body: options?.body });
    if (path.endsWith("/rpc/plan")) return Response.json({ id: "change", environmentId: "environment", status: "validated", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    return Response.json({ items: [{ caller: "api", target: "bot", version: "v1", method: "getGuild", outcome: "ok", count: 1, durationMs: 3 }] });
  };
  try {
    const client = new ControlClient("http://control.test/api/v1");
    await client.planServiceRPC("service", { rpc: null, rpcBindings: null });
    const usage = await client.serviceRPCUsage("service");
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/services/service/rpc/plan", "/api/v1/services/service/rpc/usage"]);
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(JSON.parse(calls[0].body), { rpc: null, rpcBindings: null });
    assert.equal(calls[1].method, "GET");
    assert.equal(usage.items[0]?.method, "getGuild");
  } finally { globalThis.fetch = originalFetch; }
});

test("SDK platform route validation accepts underscore actions used by MCP planning", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options) => {
    calls.push({ path: new URL(String(input)).pathname, body: options?.body });
    return Response.json({ id: "change", status: "validated" });
  };
  try {
    const client = new ControlClient("http://control.test/api/v1");
    await client.platform("mcp", "ai_propose", { environmentId: "environment", request: "create valkey resource cache" });
    assert.deepEqual(calls, [{ path: "/api/v1/platform/mcp/ai_propose", body: JSON.stringify({ environmentId: "environment", request: "create valkey resource cache" }) }]);
    await assert.rejects(() => client.platform("mcp", "bad/action", { environmentId: "environment" }), /Platform route is invalid/);
  } finally { globalThis.fetch = originalFetch; }
});

test("named platform resources forward sandbox artifacts, explicit previews, tools, and data without hiding approval", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, body: JSON.parse(options.body) });
    if (path.endsWith("/sessions/sandbox")) return Response.json({ approvalRequired: true, approval: { id: "approval", specHash: "hash", expiresAt: 1 } }, { status: 202 });
    return Response.json({ ok: true });
  };
  try {
    const client = new ControlClient("http://control.test/api/v1");
    const api = client.platformResources({ environmentId: "environment", groupId: "group" });
    const legacySandbox = await api.sessions.sandbox({ sessionId: "session", command: ["npm", "run", "test"] });
    assert.equal(legacySandbox.approvalRequired, true);
    const sandbox = await api.sessions.sandbox({ sessionId: "session", command: ["npm", "run", "test"], artifacts: ["dist/index.html"] });
    assert.equal(sandbox.approvalRequired, true);
    await api.sessions.preview({ sessionId: "session", paths: ["dist/index.html"] });
    await api.sessions.usage();
    await api.databases.createTable({ resourceId: "database", table: "orders", schema: { total: "number" }, indexes: ["total"] });
    await api.documents.createCollection({ resourceId: "documents", collection: "notes", schema: { title: "string" } });
    await api.tools.create({ name: "note-read", workerId: "worker", targetDomain: "documents", targetAction: "get", targetResourceId: "documents", expiresAt: 2 });
    await api.tools.invoke({ toolId: "tool", input: { key: "welcome" } });
    await client.platformApi({ environmentId: "environment", groupId: "group" }).appTools.call("list");
    assert.deepEqual(calls.map((call) => call.path), [
      "/api/v1/platform/sessions/sandbox", "/api/v1/platform/sessions/sandbox", "/api/v1/platform/sessions/preview", "/api/v1/platform/usage/list", "/api/v1/platform/databases/createTable", "/api/v1/platform/documents/createCollection", "/api/v1/platform/app-tools/create", "/api/v1/platform/app-tools/invoke", "/api/v1/platform/app-tools/list",
    ]);
    assert.deepEqual(calls[0].body.command, ["npm", "run", "test"]);
    assert.deepEqual(calls[0].body.artifacts, []);
    assert.deepEqual(calls[1].body.artifacts, ["dist/index.html"]);
    assert.deepEqual(calls[2].body.paths, ["dist/index.html"]);
    assert.equal(calls.every((call) => call.body.environmentId === "environment" && call.body.groupId === "group"), true);
  } finally { globalThis.fetch = originalFetch; }
});

test("disconnectGitConnection accepts Knotplane's successful empty response", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    assert.match(String(input), /\/git\/connections\/connection\/disconnect$/);
    assert.equal(options?.method, "POST");
    return new Response(null, { status: 204 });
  };
  try {
    await new ControlClient("http://control.test/api/v1").disconnectGitConnection("connection");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("service updates preserve omitted preDeploy and forward an explicit empty argv to clear it", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options) => {
    calls.push({ path: new URL(String(input)).pathname, body: options?.body });
    return Response.json({ serviceId: "service", operationId: "operation" });
  };
  try {
    const client = new ControlClient("http://control.test/api/v1");
    await client.updateService("service", { image: "api:local" });
    await client.updateService("service", { image: "api:local", preDeploy: [] });
    assert.equal(Object.hasOwn(JSON.parse(calls[0].body), "preDeploy"), false);
    assert.deepEqual(JSON.parse(calls[1].body).preDeploy, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("named P2J-N resources retain group scope, stream offsets, and service capability identity", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body);
    calls.push({ path: new URL(String(url)).pathname, body, headers: new Headers(options.headers) });
    if (body && body.name === "launch") return Response.json({ name: "launch", enabled: true, version: 2 });
    if (body && body.name === "API_KEY") return Response.json({ name: "API_KEY", value: "only-service-sees-this", version: 3, expiresAt: 4 });
    return Response.json({ ok: true, matches: [] });
  };
  try {
    const client = new ControlClient("https://control.test/api/v1");
    const scope = { environmentId: "environment", groupId: "group" };
    const resources = client.platformResources(scope);
    await resources.streams.ack({ streamId: "stream", subscriberId: "subscriber", sequence: 4 });
    await resources.streams.replay({ streamId: "stream", subscriberId: "subscriber", fromSequence: 2 });
    await resources.ai.setModel({ bindingId: "binding", model: "gpt-4.1-mini" });
    await resources.ai.vectors.query({ indexId: "vectors", namespace: "tenant-a", values: [1, 0], topK: 3 });
    await resources.s3.presign({ storeId: "store", operation: "put", key: "uploads/a.png" });
    await resources.media.image({ storeId: "store", sourceKey: "source.png", format: "webp" });
    const bound = client.capabilityClient({ token: "kp_cap_abcdefghijklmnopqrst", audience: "service:11111111-1111-4111-8111-111111111111", environmentId: "environment", groupId: "group" }).serviceBindings();
    assert.equal((await bound.flags.evaluate({ name: "launch", subject: "user-1" })).enabled, true);
    assert.equal((await bound.secrets.read({ name: "API_KEY" })).value, "only-service-sees-this");
    assert.throws(() => client.capabilityClient({ token: "kp_cap_abcdefghijklmnopqrst", audience: "worker:reader", environmentId: "environment", groupId: "group" }).serviceBindings(), /service:<uuid>/);
    assert.deepEqual(calls.map((call) => call.path), [
      "/api/v1/platform/streams/ack", "/api/v1/platform/streams/replay", "/api/v1/platform/ai-gateway/setModel", "/api/v1/platform/vectors/query", "/api/v1/platform/s3/presign", "/api/v1/platform/images/transform", "/api/v1/platform/flags/evaluate", "/api/v1/platform/secrets/read",
    ]);
    assert.deepEqual(calls[0].body, { streamId: "stream", subscriberId: "subscriber", sequence: 4, environmentId: "environment", groupId: "group" });
    assert.deepEqual(calls[1].body, { streamId: "stream", subscriberId: "subscriber", fromSequence: 2, environmentId: "environment", groupId: "group" });
    assert.equal(calls[3].body.namespace, "tenant-a");
    assert.equal(calls[6].headers.get("authorization")?.startsWith("Bearer kp_cap_"), true);
    assert.equal(calls[6].body.audience, "service:11111111-1111-4111-8111-111111111111");
    assert.equal(calls[6].headers.get("cookie"), null);
  } finally { globalThis.fetch = originalFetch; }
});
