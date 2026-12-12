import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { filterBackups, hasServiceBindingCycle, main, resolvePostgreSQLResource, resolveService } from "../packages/cli/dist/main.js";

const workspace = resolve(import.meta.dirname, "..");
const cli = resolve(workspace, "packages/cli/dist/main.js");
const trackedBin = resolve(workspace, "packages/cli/bin/knotplane.mjs");

function runCli(cwd, ...arguments_) {
  return execFileSync(process.execPath, [cli, ...arguments_], { cwd, encoding: "utf8" });
}

function runCliFailure(cwd, ...arguments_) {
  return spawnSync(process.execPath, [cli, ...arguments_], { cwd, encoding: "utf8" });
}

test("CLI init creates a runnable nginx fixture and generate writes exact aliases", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-cli-"));
  const initResult = runCli(directory, "init");
  assert.match(initResult, /Created/);
  const config = JSON.parse(await readFile(join(directory, "knotplane.config.json"), "utf8"));
  assert.equal(config.services.web.image, "nginx:alpine");
  assert.equal(config.services.web.port, 80);
  const generatedResult = runCli(directory, "generate", "knotplane.config.json", "--out", "knotplane.generated.ts");
  assert.match(generatedResult, /Generated/);
  const generated = await readFile(join(directory, "knotplane.generated.ts"), "utf8");
  assert.match(generated, /"DB": "postgresql"/);
  assert.match(generated, /"CACHE": "valkey"/);
});

test("tracked CLI bin wrapper dispatches help", () => {
  const output = execFileSync(process.execPath, [trackedBin, "help"], { cwd: workspace, encoding: "utf8" });
  assert.match(output, /Knotplane CLI/);
  assert.match(output, /changes/);
  assert.match(output, /git link/);
  assert.match(output, /sync --from environment --to environment \[--project name-or-id\]/);
});

test("generate requires a service selector for multi-service configurations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-multi-"));
  const config = {
    name: "sample",
    resources: { DB: { type: "postgresql" }, CACHE: { type: "valkey" } },
    services: {
      api: { kind: "web", image: "nginx:alpine", port: 80, bindings: { DB: "DB" } },
      worker: { kind: "bot", image: "nginx:alpine", bindings: { CACHE: "CACHE" } }
    }
  };
  await writeFile(join(directory, "knotplane.config.json"), JSON.stringify(config), "utf8");
  const failure = runCliFailure(directory, "generate", "knotplane.config.json");
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /multiple services/);
  runCli(directory, "generate", "knotplane.config.json", "--service", "worker", "--out", "worker.generated.ts");
  const generated = await readFile(join(directory, "worker.generated.ts"), "utf8");
  assert.match(generated, /"CACHE": "valkey"/);
  assert.doesNotMatch(generated, /"DB":/);
});

test("generate emits raw and typed service bindings without adding them to the resource manifest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-links-"));
  const config = {
    name: "graph",
    resources: { DB: { type: "postgresql" } },
    services: {
      backend: { kind: "web", image: "api:local", port: 3000, bindings: { DB: "DB" } },
      frontend: { kind: "web", image: "web:local", port: 3000, bindings: { DB: "DB", BACKEND: { service: "backend" } } }
    }
  };
  await writeFile(join(directory, "knotplane.config.json"), JSON.stringify(config), "utf8");
  runCli(directory, "generate", "knotplane.config.json", "--service", "frontend", "--out", "frontend.generated.ts");
  const generated = await readFile(join(directory, "frontend.generated.ts"), "utf8");
  assert.match(generated, /env = Object\.freeze/);
  assert.match(generated, /"DB": "postgresql"/);
  assert.match(generated, /"BACKEND": serviceOrigin/);
  assert.match(generated, /services = Object\.freeze/);
  assert.match(generated, /"BACKEND": service\(env\["BACKEND"\]\)/);
  assert.doesNotMatch(generated, /"BACKEND": "postgresql"/);
  assert.match(generated, /privateServices/);
  assert.match(generated, /privateService\("backend", 3000\)/);
});

test("generate omits legacy web names that cannot be reached through private DNS", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-legacy-network-"));
  const config = {
    name: "legacy",
    services: {
      api: { kind: "web", image: "api:local", port: 3000 },
      "Web API v2": { kind: "web", image: "legacy:local", port: 3000 },
      bot: { image: "bot:local" }
    }
  };
  await writeFile(join(directory, "knotplane.config.json"), JSON.stringify(config), "utf8");
  runCli(directory, "generate", "knotplane.config.json", "--service", "api", "--out", "api.generated.ts");
  const generated = await readFile(join(directory, "api.generated.ts"), "utf8");
  assert.doesNotMatch(generated, /Web API v2/);
  assert.doesNotMatch(generated, /privateServices/);
});

test("generate keeps DNS-safe inherited-property names as typed private clients", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-private-name-"));
  const config = {
    name: "network",
    services: {
      api: { kind: "web", image: "api:local", port: 3000 },
      constructor: { kind: "web", image: "peer:local", port: 4000 }
    }
  };
  await writeFile(join(directory, "knotplane.config.json"), JSON.stringify(config), "utf8");
  runCli(directory, "generate", "knotplane.config.json", "--service", "api", "--out", "api.generated.ts");
  const generated = await readFile(join(directory, "api.generated.ts"), "utf8");
  assert.match(generated, /"constructor": privateService\("constructor", 4000\)/);
});

test("generate emits a quoted private client key for a DNS-safe service beginning with a digit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-private-digit-"));
  const config = {
    name: "network",
    services: {
      api: { kind: "web", image: "api:local", port: 3000 },
      "1backend": { kind: "web", image: "peer:local", port: 4000 },
      "backend-api": { kind: "web", image: "peer:local", port: 5000 }
    }
  };
  await writeFile(join(directory, "knotplane.config.json"), JSON.stringify(config), "utf8");
  runCli(directory, "generate", "knotplane.config.json", "--service", "api", "--out", "api.generated.ts");
  const generated = await readFile(join(directory, "api.generated.ts"), "utf8");
  assert.match(generated, /"1backend": privateService\("1backend", 4000\)/);
  assert.match(generated, /"backend-api": privateService\("backend-api", 5000\)/);
});

test("CLI detects a cyclic service graph so it can stage a single Change", () => {
  const config = {
    name: "graph",
    services: {
      frontend: { kind: "web", image: "web:local", port: 3000, bindings: { BACKEND: { service: "backend" } } },
      backend: { kind: "web", image: "api:local", port: 3000, bindings: { FRONTEND: { service: "frontend" } } }
    }
  };
  assert.equal(hasServiceBindingCycle(config), true);
  assert.equal(hasServiceBindingCycle({ ...config, services: { ...config.services, backend: { ...config.services.backend, bindings: {} } } }), false);
});

test("deploy applies a cyclic private-service graph as one validated Change in development", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-cycle-deploy-"));
  const file = join(directory, "knotplane.config.json");
  await writeFile(file, JSON.stringify({
    name: "graph",
    environment: "development",
    services: {
      frontend: { kind: "web", image: "web:local", port: 3000, bindings: { BACKEND: { service: "backend" } } },
      backend: { kind: "web", image: "api:local", port: 4000, preDeploy: [], bindings: { FRONTEND: { service: "frontend" } } }
    }
  }), "utf8");
  const originalFetch = globalThis.fetch;
  const calls = [];
  let stateCalls = 0;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: options.method, body: options.body });
    if (url.pathname.endsWith("/state")) {
      stateCalls += 1;
      return Response.json(stateCalls === 1
        ? { agentOnline: true, projects: [], environments: [], resources: [], services: [] }
        : { agentOnline: true, projects: [{ id: "project", name: "graph" }], environments: [], resources: [], services: [] });
    }
    if (url.pathname.endsWith("/projects")) return Response.json({ id: "project", name: "graph" });
    if (url.pathname.endsWith("/environments")) return Response.json({ id: "environment", projectId: "project", name: "development", protected: false });
    if (url.pathname.endsWith("/changes")) return Response.json({ id: "change", environmentId: "environment", status: "validated", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    if (url.pathname.endsWith("/changes/change/apply")) return Response.json({ id: "change", environmentId: "environment", status: "applying", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    if (url.pathname.endsWith("/changes/change")) return Response.json({ id: "change", environmentId: "environment", status: "applied", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["deploy", file, "--url", "http://control.test/api/v1"]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/state", "/api/v1/projects", "/api/v1/state", "/api/v1/environments", "/api/v1/changes", "/api/v1/changes/change/apply", "/api/v1/changes/change"]);
    const plan = JSON.parse(calls[4].body);
    assert.deepEqual(plan.services.map((service) => service.name), ["backend", "frontend"]);
    assert.deepEqual(plan.services.find((service) => service.name === "backend").links, { FRONTEND: "frontend" });
    assert.deepEqual(plan.services.find((service) => service.name === "backend").preDeploy, []);
    assert.deepEqual(plan.services.find((service) => service.name === "frontend").links, { BACKEND: "backend" });
    assert.equal(JSON.parse(calls[5].body).specHash, "hash");
  } finally { globalThis.fetch = originalFetch; }
});

test("deploy and plan forward validated preDeploy argv without a shell string", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-predeploy-"));
  const file = join(directory, "knotplane.config.json");
  await writeFile(file, JSON.stringify({
    name: "hooks",
    environment: "development",
    services: { api: { kind: "web", image: "api:local", port: 3000, preDeploy: [] } }
  }), "utf8");
  const originalFetch = globalThis.fetch;
  const calls = [];
  let stateCalls = 0;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: options.method, body: options.body });
    if (url.pathname.endsWith("/state")) {
      stateCalls += 1;
      return Response.json({ agentOnline: true, projects: stateCalls > 1 ? [{ id: "project", name: "hooks" }] : [], environments: stateCalls > 2 ? [{ id: "environment", projectId: "project", name: "development", protected: false }] : [], resources: [], services: [] });
    }
    if (url.pathname.endsWith("/projects")) return Response.json({ id: "project", name: "hooks" });
    if (url.pathname.endsWith("/environments")) return Response.json({ id: "environment", projectId: "project", name: "development", protected: false });
    if (url.pathname.endsWith("/services")) return Response.json({ serviceId: "service", operationId: "operation" });
    if (url.pathname.endsWith("/operations/operation")) return Response.json({ id: "operation", serviceId: "service", state: "succeeded", error: null });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["deploy", file, "--url", "http://control.test/api/v1"]);
    const deployment = calls.find((call) => call.path.endsWith("/services"));
    assert.deepEqual(JSON.parse(deployment.body).preDeploy, []);
  } finally { globalThis.fetch = originalFetch; }
});

function restartState(protectedEnvironment) {
  return {
    agentOnline: true,
    projects: [{ id: "project", name: "sample" }],
    environments: [{ id: "environment", projectId: "project", name: protectedEnvironment ? "production" : "development", protected: protectedEnvironment }],
    resources: [],
    services: [{ id: "service", environmentId: "environment", name: "api", desired: "running", state: "running", containerId: "container", lastError: null, operationId: null }]
  };
}

test("restart stages a protected service without applying it", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: options.method, body: options.body });
    if (url.pathname.endsWith("/state")) return Response.json(restartState(true));
    if (url.pathname.endsWith("/changes")) return Response.json({ id: "change", environmentId: "environment", status: "awaiting_approval", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["restart", "api", "--project", "sample", "--environment", "production", "--url", "http://control.test/api/v1"]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/state", "/api/v1/changes"]);
    assert.deepEqual(JSON.parse(calls[1].body), { environmentId: "environment", actions: [{ serviceId: "service", action: "restart" }] });
  } finally { globalThis.fetch = originalFetch; }
});

test("restart applies an unprotected service through a Change and waits for completion", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: options.method, body: options.body });
    if (url.pathname.endsWith("/state")) return Response.json(restartState(false));
    if (url.pathname.endsWith("/changes")) return Response.json({ id: "change", environmentId: "environment", status: "validated", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    if (url.pathname.endsWith("/changes/change/apply")) return Response.json({ id: "change", environmentId: "environment", status: "applying", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    if (url.pathname.endsWith("/changes/change")) return Response.json({ id: "change", environmentId: "environment", status: "applied", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["restart", "api", "--project", "sample", "--environment", "development", "--url", "http://control.test/api/v1"]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/state", "/api/v1/changes", "/api/v1/changes/change/apply", "/api/v1/changes/change"]);
    assert.equal(JSON.parse(calls[2].body).specHash, "hash");
  } finally { globalThis.fetch = originalFetch; }
});

test("restart reports a terminal Change failure", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/state")) return Response.json(restartState(false));
    if (path.endsWith("/changes")) return Response.json({ id: "change", environmentId: "environment", status: "validated", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    if (path.endsWith("/changes/change/apply")) return Response.json({ id: "change", environmentId: "environment", status: "applying", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    if (path.endsWith("/changes/change")) return Response.json({ id: "change", environmentId: "environment", status: "partially_failed", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [{ kind: "service", name: "api", action: "restart", status: "failed", error: "container did not become healthy" }] });
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    await assert.rejects(main(["restart", "api", "--project", "sample", "--environment", "development", "--url", "http://control.test/api/v1"]), /container did not become healthy/);
  } finally { globalThis.fetch = originalFetch; }
});

function backupState(options = {}) {
  return {
    agentOnline: true,
    projects: [{ id: "project", name: "sample" }],
    environments: [{ id: "environment", projectId: "project", name: "development", protected: false }],
    resources: [{ id: "database", environmentId: "environment", name: "db", type: "postgresql", state: "running", lastError: null }],
    services: [],
    backups: [],
    ...options
  };
}

const completedBackup = { id: "backup", kind: "backup", status: "succeeded", projectId: "project", environmentId: "environment", resourceId: "database", resourceName: "db", createdAt: 1, completedAt: 2, bytes: 1536, checksum: "checksum" };

test("backup resolves one PostgreSQL resource, submits no contents, and waits for completion", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: options.method, body: options.body });
    if (url.pathname.endsWith("/state")) return Response.json(backupState());
    if (url.pathname.endsWith("/backups")) return Response.json({ ...completedBackup, status: "queued" }, { status: 202 });
    if (url.pathname.endsWith("/backups/backup")) return Response.json(completedBackup);
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["backup", "db", "--project", "sample", "--environment", "development", "--url", "http://control.test/api/v1"]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/state", "/api/v1/backups", "/api/v1/backups/backup"]);
    assert.deepEqual(JSON.parse(calls[1].body), { resourceId: "database" });
  } finally { globalThis.fetch = originalFetch; }
});

test("backup rejects an ambiguous or non-PostgreSQL resource before any job is created", () => {
  const state = backupState({
    environments: [{ id: "one", projectId: "project", name: "development" }, { id: "two", projectId: "project", name: "staging" }],
    resources: [
      { id: "one-db", environmentId: "one", name: "db", type: "postgresql", state: "running", lastError: null },
      { id: "two-db", environmentId: "two", name: "db", type: "postgresql", state: "running", lastError: null },
      { id: "cache", environmentId: "one", name: "cache", type: "valkey", state: "running", lastError: null }
    ]
  });
  assert.throws(() => resolvePostgreSQLResource(state, "db", undefined, "sample"), /ambiguous/);
  assert.throws(() => resolvePostgreSQLResource(state, "cache", "development", "sample"), /PostgreSQL resource not found/);
  assert.equal(resolvePostgreSQLResource(state, "db", "staging", "sample").id, "two-db");
});

test("restore only targets a brand-new non-production environment and waits for its terminal job", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const restore = { id: "restore", kind: "restore", status: "succeeded", projectId: "project", environmentId: "environment", resourceId: "database", resourceName: "db", createdAt: 3, completedAt: 4, backupId: "backup", targetEnvironmentName: "recovered" };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: options.method, body: options.body });
    if (url.pathname.endsWith("/backups/backup")) return Response.json(completedBackup);
    if (url.pathname.endsWith("/state")) return Response.json(backupState());
    if (url.pathname.endsWith("/backups/backup/restore")) return Response.json({ ...restore, status: "queued" }, { status: 202 });
    if (url.pathname.endsWith("/backups/restore")) return Response.json(restore);
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["restore", "backup", "--environment", "recovered", "--url", "http://control.test/api/v1"]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/backups/backup", "/api/v1/state", "/api/v1/backups/backup/restore", "/api/v1/backups/restore"]);
    assert.deepEqual(JSON.parse(calls[2].body), { environmentName: "recovered" });
  } finally { globalThis.fetch = originalFetch; }
});

test("restore refuses an existing or production environment before creating a job", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input) => {
    calls += 1;
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/backups/backup")) return Response.json(completedBackup);
    if (path.endsWith("/state")) return Response.json(backupState({ environments: [{ id: "existing", projectId: "project", name: "recovered" }] }));
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    await assert.rejects(main(["restore", "backup", "--environment", "recovered", "--url", "http://control.test/api/v1"]), /already exists/);
    assert.equal(calls, 2);
    await assert.rejects(main(["restore", "backup", "--environment", "production", "--url", "http://control.test/api/v1"]), /non-production/);
  } finally { globalThis.fetch = originalFetch; }
});

test("backups lists source and restore-destination history while excluding unrelated environments", async () => {
  const jobs = [
    completedBackup,
    { ...completedBackup, id: "restore", kind: "restore", targetEnvironmentId: "recovered", targetEnvironmentName: "recovered" },
    { ...completedBackup, id: "other", environmentId: "other-env", resourceName: "other" }
  ];
  assert.deepEqual(filterBackups(jobs, new Set(["environment"])).map((job) => job.id), ["backup", "restore"]);
  assert.deepEqual(filterBackups(jobs, new Set(["recovered"])).map((job) => job.id), ["restore"]);
  assert.deepEqual(filterBackups(jobs, new Set(["other-env"])).map((job) => job.id), ["other"]);
});

test("service lookup never selects an ambiguous project or environment", () => {
  const state = {
    agentOnline: true,
    projects: [{ id: "project-1", name: "one" }, { id: "project-2", name: "two" }],
    environments: [{ id: "environment-1", projectId: "project-1", name: "production" }, { id: "environment-2", projectId: "project-2", name: "production" }],
    resources: [],
    services: [
      { id: "service-1", environmentId: "environment-1", name: "api", desired: "running", state: "running", containerId: null, lastError: null, operationId: null },
      { id: "service-2", environmentId: "environment-2", name: "api", desired: "running", state: "running", containerId: null, lastError: null, operationId: null }
    ]
  };
  assert.throws(() => resolveService(state, "api", undefined, undefined), /ambiguous/);
  assert.throws(() => resolveService(state, "api", "production", undefined), /ambiguous/);
  assert.equal(resolveService(state, "api", "production", "two").id, "service-2");
  assert.equal(resolveService(state, "api", "environment-1", undefined).id, "service-1");
});
