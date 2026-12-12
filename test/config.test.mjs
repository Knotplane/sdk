import assert from "node:assert/strict";
import test from "node:test";
import { defineProject, validateProject } from "../packages/config/dist/index.js";
import { bindings, ControlClient } from "../packages/sdk/dist/index.js";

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

test("binding runtime validates the manifest and URLs", () => {
  const env = bindings({ DB: "postgresql", CACHE: "valkey" }, {
    KNOTPLANE_BINDINGS: JSON.stringify({ DB: "postgresql", CACHE: "valkey" }),
    DB: "postgresql://app:pass@db:5432/app",
    CACHE: "redis://:pass@cache:6379/0"
  });
  assert.equal(env.DB.startsWith("postgresql://"), true);
  assert.throws(() => bindings({ DB: "postgresql" }, { KNOTPLANE_BINDINGS: "{}", DB: "postgresql://db/app" }));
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
