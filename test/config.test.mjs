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
    await client.actOnChange("change", "approve", "hash");
    await client.createPreview("environment", "pr-1", 24);
    await client.createGitConnection({ serviceId: "service", repositoryId: 1, branch: "main", secret: "never-logged", autoDeploy: true, previews: true });
    await client.disconnectGitConnection("connection");
    assert.deepEqual(calls.map((call) => new URL(call.input).pathname), [
      "/api/v1/changes", "/api/v1/changes/change/approve", "/api/v1/previews", "/api/v1/git/connections", "/api/v1/git/connections/connection/disconnect"
    ]);
    assert.equal(JSON.parse(calls[1].body).specHash, "hash");
    assert.equal(JSON.parse(calls[2].body).ttlHours, 24);
  } finally {
    globalThis.fetch = originalFetch;
  }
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
