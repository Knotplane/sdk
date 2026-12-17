import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { assertImportHasNoVariableValues, computeDrift, exportConfiguration, filterBackups, hasServiceBindingCycle, main, parseTeamRedemptionInput, redactEnvironmentSnapshot, resolvePostgreSQLResource, resolveService } from "../packages/cli/dist/main.js";
import { ControlClient, PlatformCapabilityClient } from "../packages/sdk/dist/index.js";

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
  assert.match(output, /sync --from environment --to environment \[--services api,web\] \[--resources db\]/);
});

test("Service Volume backup CLI keeps operations scoped, stopped, and free of archive details", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const calls = [];
  let output = "";
  const state = {
    agentOnline: true,
    projects: [{ id: "project", name: "sample" }],
    environments: [
      { id: "source-env", projectId: "project", name: "staging", protected: true },
      { id: "target-env", projectId: "project", name: "restore" },
      { id: "protected-target-env", projectId: "project", name: "protected-target", protected: true },
    ],
    resources: [],
    services: [
      { id: "source-service", environmentId: "source-env", name: "source", volumes: [{ name: "uploads", mountPath: "/data" }], desired: "stopped", state: "stopped", containerId: null, lastError: null, operationId: null },
      { id: "running-source-service", environmentId: "source-env", name: "running-source", volumes: [{ name: "uploads", mountPath: "/data" }], desired: "running", state: "running", containerId: null, lastError: null, operationId: null },
      { id: "target-service", environmentId: "target-env", name: "target", volumes: [{ name: "uploads-copy", mountPath: "/data" }], desired: "stopped", state: "stopped", containerId: null, lastError: null, operationId: null },
      { id: "readonly-target-service", environmentId: "target-env", name: "readonly-target", volumes: [{ name: "uploads-copy", mountPath: "/data", readOnly: true }], desired: "stopped", state: "stopped", containerId: null, lastError: null, operationId: null },
      { id: "protected-target-service", environmentId: "protected-target-env", name: "protected-target", volumes: [{ name: "uploads-copy", mountPath: "/data" }], desired: "stopped", state: "stopped", containerId: null, lastError: null, operationId: null },
    ],
  };
  const queued = { id: "job-create", kind: "backup", status: "queued", projectId: "project", environmentId: "source-env", serviceId: "source-service", volumeName: "uploads", backupId: null, targetServiceId: null, targetVolumeName: null, bytes: null, checksum: null, error: null, createdAt: 1, completedAt: null, archivePath: "/private/archive" };
  // The source service may later be redeployed without its original Volume.
  // Verify/restore must rely on immutable backup metadata, not a live source declaration.
  const complete = { ...queued, id: "backup-complete", serviceId: "retired-service", status: "succeeded", bytes: 1024, completedAt: 2 };
  const policy = { id: "policy", serviceId: "source-service", volumeName: "uploads", environmentId: "source-env", intervalMinutes: 60, retainCount: 3, nextAttemptAt: 3, lastSkipReason: null, lastRunAt: null, createdAt: 1, updatedAt: 1, archivePath: "/private/policy" };
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, method: options.method, body: options.body, headers: new Headers(options.headers) });
    if (path.endsWith("/state")) return Response.json(state);
    if (path.endsWith("/service-volume-backups") && options.method === "GET") return Response.json({ items: [complete], policies: [policy] });
    if (path.endsWith("/service-volume-backups") && options.method === "POST") return Response.json(queued, { status: 202 });
    if (path.endsWith("/service-volume-backups/backup-complete") && options.method === "GET") return Response.json(complete);
    if (path.endsWith("/service-volume-backups/backup-complete/verify") && options.method === "POST") return Response.json({ verified: true, bytes: 1024, checksum: "checksum-metadata" });
    if (path.endsWith("/service-volume-backups/backup-complete") && options.method === "DELETE") return Response.json({ deleted: true });
    if (path.endsWith("/service-volume-backups/backup-complete/restore") && options.method === "POST") return Response.json({ ...queued, id: "restore-job", kind: "restore", targetServiceId: "target-service", targetVolumeName: "uploads-copy" }, { status: 202 });
    if (path.endsWith("/service-volume-backups/policies") && options.method === "POST") return Response.json(policy);
    if (path.endsWith("/service-volume-backups/policies/policy") && options.method === "DELETE") return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${path} ${options.method}`);
  };
  process.stdout.write = (value) => { output += String(value); return true; };
  try {
    const common = ["--project", "sample", "--environment", "staging", "--url", "http://control.test/api/v1"];
    await main(["volume-backups", "list", "source", ...common, "--json"]);
    await main(["volume-backups", "create", "source", "--volume", "uploads", ...common]);
    await main(["volume-backups", "policy", "set", "source", "--volume", "uploads", "--interval-minutes", "60", "--retain", "3", ...common]);
    await main(["volume-backups", "policy", "set", "running-source", "--volume", "uploads", "--interval-minutes", "5", "--retain", "1000", ...common]);
    await main(["volume-backups", "verify", "backup-complete", "--url", "http://control.test/api/v1"]);
    await main(["volume-backups", "restore", "backup-complete", "--target-service", "target", "--target-environment", "restore", "--volume", "uploads-copy", "--project", "sample", "--url", "http://control.test/api/v1"]);
    await main(["volume-backups", "delete", "backup-complete", "--confirm", "--url", "http://control.test/api/v1"]);
    await main(["volume-backups", "policy", "remove", "policy", "--url", "http://control.test/api/v1"]);
    assert.deepEqual(JSON.parse(calls.find((call) => call.path.endsWith("/service-volume-backups") && call.method === "POST").body), { serviceId: "source-service", volumeName: "uploads" });
    assert.deepEqual(JSON.parse(calls.find((call) => call.path.endsWith("/service-volume-backups/policies") && call.method === "POST").body), { serviceId: "source-service", volumeName: "uploads", intervalMinutes: 60, retainCount: 3 });
    assert.deepEqual(JSON.parse(calls.find((call) => call.path.endsWith("/backup-complete/restore")).body), { targetServiceId: "target-service", targetVolumeName: "uploads-copy" });
    assert.deepEqual(JSON.parse(calls.find((call) => call.path.endsWith("/backup-complete/verify")).body), {});
    assert.equal(calls.find((call) => call.path.endsWith("/service-volume-backups") && call.method === "POST").headers.get("origin"), "http://control.test");
    assert.doesNotMatch(output, /archivePath|private\/archive|private\/policy/);
    await assert.rejects(() => main(["volume-backups", "restore", "backup-complete", "--target-service", "protected-target", "--target-environment", "protected-target", "--volume", "uploads-copy", "--project", "sample", "--url", "http://control.test/api/v1"]), /non-protected/);
    await assert.rejects(() => main(["volume-backups", "restore", "backup-complete", "--target-service", "readonly-target", "--target-environment", "restore", "--volume", "uploads-copy", "--project", "sample", "--url", "http://control.test/api/v1"]), /writable/);
    const before = calls.length;
    await assert.rejects(() => main(["volume-backups", "restore", "backup-complete", "--target-service", "source", "--target-environment", "staging", "--volume", "uploads", "--project", "sample", "--url", "http://control.test/api/v1"]), /different environment/);
    assert.equal(calls.slice(before).some((call) => call.path.endsWith("/restore")), false);
    const beforePolicy = calls.length;
    for (const flags of [
      ["--interval-minutes", "4", "--retain", "1"],
      ["--interval-minutes", "525601", "--retain", "1"],
      ["--interval-minutes", "5", "--retain", "0"],
      ["--interval-minutes", "5", "--retain", "1001"],
    ]) {
      await assert.rejects(() => main(["volume-backups", "policy", "set", "source", "--volume", "uploads", ...flags, ...common]), /must be an integer/);
    }
    assert.equal(calls.slice(beforePolicy).some((call) => call.path.endsWith("/service-volume-backups/policies") && call.method === "POST"), false, "invalid policy bounds must not reach Control");
    const beforeDelete = calls.length;
    await assert.rejects(() => main(["volume-backups", "delete", "backup-complete", "--url", "http://control.test/api/v1"]), /--confirm/);
    assert.equal(calls.length, beforeDelete, "backup deletion must require explicit confirmation before any request");
  } finally {
    process.stdout.write = originalWrite;
    globalThis.fetch = originalFetch;
  }
});

test("local dev refuses remote control URLs until the user explicitly opts in", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-dev-"));
  await writeFile(join(directory, "knotplane.config.json"), JSON.stringify({ name: "sample", environment: "development", services: { api: { kind: "web", image: "nginx:alpine", port: 80 } } }), "utf8");
  const remote = runCliFailure(directory, "dev", "--url", "https://control.example.com/api/v1");
  assert.equal(remote.status, 1);
  assert.match(remote.stderr, /--remote/);
  const local = runCli(directory, "dev");
  assert.match(local, /local development manifest/);
  const manifest = JSON.parse(await readFile(join(directory, ".knotplane", "dev.json"), "utf8"));
  assert.equal(manifest.remote, false);
  assert.equal(manifest.environment, "development");
  const command = JSON.stringify([process.execPath, "-e", "require('node:fs').writeFileSync('dev-bindings.json', JSON.stringify({ dev: process.env.KNOTPLANE_DEV, manifest: process.env.KNOTPLANE_BINDINGS, db: process.env.DB }))"]);
  runCli(directory, "dev", "--run", "--service", "api", "--command-json", command);
  const bindings = JSON.parse(await readFile(join(directory, "dev-bindings.json"), "utf8"));
  assert.equal(bindings.dev, "1");
  assert.equal(bindings.manifest, "{}");
  assert.equal(bindings.db, undefined);
});

test("environment snapshots never contain values and drift identifies only desired-state metadata", () => {
  const snapshot = redactEnvironmentSnapshot("sample", "staging", { project: ["API_TOKEN", "API_TOKEN", "bad-name"], environment: ["FEATURE_FLAG"] });
  assert.deepEqual(snapshot.variables, { project: ["API_TOKEN"], environment: ["FEATURE_FLAG"] });
  assert.equal(JSON.stringify(snapshot).includes("value"), false);
  const state = {
    agentOnline: true,
    projects: [{ id: "project", name: "sample" }],
    environments: [{ id: "staging", projectId: "project", name: "staging" }],
    resources: [{ id: "db", environmentId: "staging", name: "db", type: "postgresql", state: "ready", lastError: null }, { id: "extra", environmentId: "staging", name: "extra", type: "valkey", state: "ready", lastError: null }],
    services: [{ id: "api", environmentId: "staging", name: "api", image: "nginx:1.27", kind: "web", desired: "running", state: "running", containerId: null, lastError: null, operationId: null }],
  };
  const definition = { name: "sample", environment: "staging", resources: { DB: { type: "postgresql", name: "db" } }, services: { api: { kind: "web", image: "nginx:alpine", port: 80 }, worker: { image: "worker:local" } } };
  assert.deepEqual(computeDrift(definition, state, state.environments[0]), [
    { kind: "resource", name: "extra", change: "unexpected", fields: [] },
    { kind: "service", name: "api", change: "different", fields: ["image"] },
    { kind: "service", name: "worker", change: "missing", fields: [] },
  ]);
  const exported = exportConfiguration(state, state.projects[0], state.environments[0]);
  assert.equal(exported.resources.DB.name, "db");
  assert.equal(JSON.stringify(exported).includes("API_TOKEN"), false);
});

test("IaC import plans first, applies only with --apply, and rejects variable values", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-import-"));
  await writeFile(join(directory, "safe.json"), JSON.stringify({ name: "sample", environment: "development", services: { api: { kind: "web", image: "nginx:alpine", port: 80 } } }), "utf8");
  assert.throws(() => assertImportHasNoVariableValues({ name: "sample", services: { api: { image: "nginx:alpine", variables: { SECRET: "value" } } } }), /refuses service variable/);
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const calls = [];
  let output = "";
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, method: options.method, body: options.body });
    if (path.endsWith("/state")) return Response.json({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "development", projectId: "project", name: "development" }], resources: [], services: [] });
    if (path.endsWith("/changes") && options.method === "POST") return Response.json({ id: "change", environmentId: "development", status: "validated", baseRevision: "base", specHash: "hash", expiresAt: Date.now() + 1_000, items: [] });
    if (path.endsWith("/changes/change/apply")) return Response.json({ id: "change", environmentId: "development", status: "applying", baseRevision: "base", specHash: "hash", expiresAt: Date.now() + 1_000, items: [] });
    if (path.endsWith("/changes/change")) return Response.json({ id: "change", environmentId: "development", status: "applied", baseRevision: "base", specHash: "hash", expiresAt: Date.now() + 1_000, items: [] });
    throw new Error(`Unexpected request: ${path}`);
  };
  process.stdout.write = (value) => { output += String(value); return true; };
  try {
    await main(["import", join(directory, "safe.json"), "--url", "http://control.test/api/v1"]);
    assert.equal(calls.some((call) => call.path.endsWith("/apply")), false);
    await main(["import", join(directory, "safe.json"), "--apply", "--url", "http://control.test/api/v1"]);
    assert.equal(calls.some((call) => call.path.endsWith("/apply")), true);
    assert.match(output, /No changes applied/);
  } finally { process.stdout.write = originalWrite; globalThis.fetch = originalFetch; }
});

test("P2J-N CLI aliases keep group scope and accept stream/AI/vector operations", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, body: options.body });
    if (path.endsWith("/state")) return Response.json({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development" }], resources: [], services: [] });
    return Response.json({ ok: true });
  };
  process.stdout.write = () => true;
  try {
    const shared = ["--environment", "development", "--group", "group", "--project", "sample", "--url", "http://control.test/api/v1"];
    await main(["streams", "ack", ...shared, "--data", '{"streamId":"stream","subscriberId":"subscriber","sequence":2}']);
    await main(["ai", "setModel", ...shared, "--data", '{"bindingId":"binding","model":"gpt-4.1-mini"}']);
    await main(["vectors", "query", ...shared, "--data", '{"indexId":"index","namespace":"tenant","values":[1,0]}']);
    assert.deepEqual(calls.filter((call) => !call.path.endsWith("/state")).map((call) => call.path), ["/api/v1/platform/streams/ack", "/api/v1/platform/ai-gateway/setModel", "/api/v1/platform/vectors/query"]);
    assert.deepEqual(JSON.parse(calls.find((call) => call.path.endsWith("/streams/ack")).body), { streamId: "stream", subscriberId: "subscriber", sequence: 2, environmentId: "environment", groupId: "group" });
  } finally { process.stdout.write = originalWrite; globalThis.fetch = originalFetch; }
});

test("team redemption accepts credentials only from one stdin JSON document", async () => {
  assert.deepEqual(parseTeamRedemptionInput('{"token":"invitation-token","password":"sufficient-password","displayName":"Developer"}'), { token: "invitation-token", password: "sufficient-password", displayName: "Developer" });
  assert.throws(() => parseTeamRedemptionInput('{"token":"visible-token","password":"short"}'), /input is invalid/);
  assert.throws(() => parseTeamRedemptionInput('{"token":"x","password":"sufficient-password","unexpected":true}'), /input is invalid/);
  await assert.rejects(() => main(["team", "redeem", "visible-token", "--password-stdin"]), (error) => {
    assert.doesNotMatch(error.message, /visible-token/);
    return /token-stdin/.test(error.message);
  });
});

test("selected sync uses the dedicated endpoint and rejects blank, duplicate, or unknown names before planning", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const calls = [];
  let output = "";
  const state = {
    agentOnline: true,
    projects: [{ id: "project", name: "sample" }],
    environments: [
      { id: "staging", projectId: "project", name: "staging" },
      { id: "production", projectId: "project", name: "production", protected: true },
    ],
    resources: [{ id: "db", environmentId: "staging", name: "db", type: "postgresql", state: "ready", lastError: null }],
    services: [{ id: "api", environmentId: "staging", name: "api", desired: "running", state: "running", containerId: null, lastError: null, operationId: null }],
  };
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, method: options.method, body: options.body });
    if (path.endsWith("/state")) return Response.json(state);
    if (path.endsWith("/changes/sync")) return Response.json({ id: "change", environmentId: "production", sourceEnvironmentId: "staging", status: "awaiting_approval", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    if (path.endsWith("/changes")) return Response.json({ id: "full-change", environmentId: "production", sourceEnvironmentId: "staging", status: "awaiting_approval", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    throw new Error(`Unexpected request: ${path}`);
  };
  process.stdout.write = (value) => { output += String(value); return true; };
  try {
    await main(["sync", "--from", "staging", "--to", "production", "--services", "api", "--resources", "db", "--project", "sample", "--url", "http://control.test/api/v1"]);
    const selected = calls.find((call) => call.path.endsWith("/changes/sync"));
    assert.deepEqual(JSON.parse(selected.body), { environmentId: "production", sourceEnvironmentId: "staging", selection: { services: ["api"], resources: ["db"] } });
    assert.match(output, /\"change\"/);

    for (const args of [
      ["--services", ""],
      ["--services", "api,api"],
      ["--services", "missing"],
      ["--resources", "missing"],
      ["--service", "api"],
      ["--resource", "db"],
    ]) {
      const before = calls.length;
      await assert.rejects(() => main(["sync", "--from", "staging", "--to", "production", ...args, "--project", "sample", "--url", "http://control.test/api/v1"]));
      assert.equal(calls.slice(before).some((call) => call.path.endsWith("/changes") || call.path.endsWith("/changes/sync")), false, "invalid selected sync must not become a full sync");
    }
    const beforePositional = calls.length;
    await assert.rejects(() => main(["sync", "typo", "--from", "staging", "--to", "production", "--project", "sample", "--url", "http://control.test/api/v1"]), /Usage/);
    assert.equal(calls.length, beforePositional, "unexpected sync positionals must not reach Control");
    const beforeFull = calls.length;
    await main(["sync", "--from", "staging", "--to", "production", "--project", "sample", "--url", "http://control.test/api/v1"]);
    assert.equal(calls.slice(beforeFull).some((call) => call.path.endsWith("/changes")), true, "the original full sync remains explicit when selectors are omitted");
  } finally {
    process.stdout.write = originalWrite;
    globalThis.fetch = originalFetch;
  }
});

test("shared variables list names and scope writes without a fallback scope", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const calls = [];
  let output = "";
  const state = { agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development" }], resources: [], services: [] };
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, method: options.method, body: options.body });
    if (path.endsWith("/state")) return Response.json(state);
    if (path.endsWith("/variables") && options.method === "GET") return Response.json({ names: ["API_TOKEN"], version: "v1" });
    if (path.endsWith("/variables") && options.method === "POST") return Response.json({ names: [], version: "v2" });
    throw new Error(`Unexpected request: ${path}`);
  };
  process.stdout.write = (value) => { output += String(value); return true; };
  try {
    await main(["variables", "list", "--project", "sample", "--url", "http://control.test/api/v1"]);
    assert.match(output, /API_TOKEN/);
    await main(["variables", "unset", "API_TOKEN", "--environment", "development", "--url", "http://control.test/api/v1"]);
    assert.deepEqual(JSON.parse(calls.at(-1).body), { version: "v1", set: {}, unset: ["API_TOKEN"] });
    for (const args of [
      ["variables", "list", "--project", "sample", "--environment", "development"],
      ["variables", "unset", "bad-name", "--project", "sample"],
      ["variables", "set", "API_TOKEN", "--project", "sample"],
      ["variables", "list", "--service", "api"],
    ]) {
      const before = calls.length;
      await assert.rejects(() => main([...args, "--url", "http://control.test/api/v1"]));
      assert.equal(calls.length, before, "an invalid shared-variable command must not choose another scope");
    }
  } finally { process.stdout.write = originalWrite; globalThis.fetch = originalFetch; }
});

test("shared variable set accepts its value only from stdin and prints names only", async () => {
  const received = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    received.push({ path: request.url, body: raw ? JSON.parse(raw) : undefined });
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/v1/state") return response.end(JSON.stringify({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [], resources: [], services: [] }));
    if (request.url === "/api/v1/projects/project/variables" && request.method === "GET") return response.end(JSON.stringify({ names: ["OLD_FLAG"], version: "v1" }));
    if (request.url === "/api/v1/projects/project/variables" && request.method === "POST") return response.end(JSON.stringify({ names: ["API_TOKEN", "OLD_FLAG"], version: "v2" }));
    response.statusCode = 404;
    return response.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/v1`;
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-shared-variables-"));
  const sessionFile = join(directory, "session.json");
  await writeFile(sessionFile, JSON.stringify({ url, cookie: "kp_session=test" }), "utf8");
  const child = spawn(process.execPath, [cli, "variables", "set", "API_TOKEN", "--value-stdin", "--project", "sample", "--url", url], { cwd: directory, env: { ...process.env, KNOTPLANE_SESSION_FILE: sessionFile }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  child.stdin.end("stdin-only-value");
  const [exitCode] = await once(child, "close");
  await new Promise((done) => server.close(() => done()));
  assert.equal(exitCode, 0, stderr);
  assert.deepEqual(received.map((item) => item.path), ["/api/v1/state", "/api/v1/projects/project/variables", "/api/v1/projects/project/variables"]);
  assert.deepEqual(received.at(-1)?.body, { version: "v1", set: { API_TOKEN: "stdin-only-value" }, unset: [] });
  assert.match(stdout, /API_TOKEN/);
  assert.doesNotMatch(stdout, /stdin-only-value/);
});

test("GitHub App CLI lists permitted repos, links a service without secrets, and imports a web service", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const calls = [];
  let output = "";
  const state = {
    agentOnline: true,
    projects: [{ id: "project", name: "sample" }],
    environments: [{ id: "environment", projectId: "project", name: "production", protected: true }],
    resources: [],
    services: [{ id: "service", environmentId: "environment", name: "api", desired: "running", state: "running", containerId: null, lastError: null, operationId: null }],
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(options.headers);
    calls.push({ path: url.pathname, method: options.method, body: options.body, headers });
    if (url.pathname.endsWith("/state")) return Response.json(state);
    if (url.pathname.endsWith("/github-app/repositories")) return Response.json({ repositories: [{ installationId: 9, repositoryId: 42, repository: "Knotplane/Private-App", defaultBranch: "main", private: true }, { installationId: 9, repositoryId: 43, repository: "Knotplane/Cool_App.v2", defaultBranch: "main", private: true }] });
    if (url.pathname.endsWith("/github-app/connections")) return Response.json({ id: "connection", serviceId: "service", installationId: 9, repositoryId: 42, repository: "Knotplane/Private-App", branch: "main", autoDeploy: true, previews: true, webhookPath: "/api/v1/webhooks/github-app" });
    if (url.pathname.endsWith("/github-app/import")) return Response.json({ change: { id: "change", environmentId: "environment", status: "awaiting_approval", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] }, repository: "Knotplane/Private-App", branch: "release", sha: "a".repeat(40) });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  process.stdout.write = (value) => { output += String(value); return true; };
  try {
    await main(["git", "repos", "--url", "https://control.example.test/api/v1"]);
    assert.match(output, /Knotplane\/Private-App/);
    output = "";
    await main(["git", "link", "api", "--project", "sample", "--environment", "production", "--repo", "knotplane/private-app", "--auto-deploy", "--previews", "--url", "https://control.example.test/api/v1"]);
    const link = calls.find((call) => call.path.endsWith("/github-app/connections"));
    assert.equal(link.headers.get("origin"), "https://control.example.test");
    assert.deepEqual(JSON.parse(link.body), { serviceId: "service", installationId: 9, repositoryId: 42, branch: "main", autoDeploy: true, previews: true });
    assert.doesNotMatch(String(link.body), /secret/i);
    await main(["git", "import", "knotplane/private-app", "--project", "sample", "--environment", "production", "--name", "api-next", "--branch", "release", "--domain", "api.example.com", "--no-auto-deploy", "--no-previews", "--url", "https://control.example.test/api/v1"]);
    const imported = calls.find((call) => call.path.endsWith("/github-app/import"));
    assert.equal(imported.headers.get("origin"), "https://control.example.test");
    assert.deepEqual(JSON.parse(imported.body), { environmentId: "environment", installationId: 9, repositoryId: 42, name: "api-next", kind: "web", branch: "release", port: 3000, domains: ["api.example.com"], autoDeploy: false, previews: false });
    assert.match(output, /awaiting_approval/);
    await main(["git", "import", "knotplane/private-app", "--project", "sample", "--environment", "production", "--url", "https://control.example.test/api/v1"]);
    const defaultImported = calls.filter((call) => call.path.endsWith("/github-app/import")).at(-1);
    assert.deepEqual(JSON.parse(defaultImported.body), { environmentId: "environment", installationId: 9, repositoryId: 42, name: "private-app", kind: "web", branch: "main", port: 3000, autoDeploy: true, previews: true });
    await main(["git", "import", "knotplane/cool_app.v2", "--project", "sample", "--environment", "production", "--url", "https://control.example.test/api/v1"]);
    const normalizedImported = calls.filter((call) => call.path.endsWith("/github-app/import")).at(-1);
    assert.equal(JSON.parse(normalizedImported.body).name, "cool-app-v2");
    const importsBeforeRejectedInput = calls.filter((call) => call.path.endsWith("/github-app/import")).length;
    await assert.rejects(() => main(["git", "import", "knotplane/private-app", "--project", "sample", "--environment", "production", "--name", "Bad_Name", "--url", "https://control.example.test/api/v1"]), /Imported service name/);
    await assert.rejects(() => main(["git", "import", "knotplane/private-app", "--project", "sample", "--environment", "production", "--branch", "release..unsafe", "--url", "https://control.example.test/api/v1"]), /branch is invalid/);
    await assert.rejects(() => main(["git", "link", "api", "--project", "sample", "--environment", "production", "--repo", "knotplane/private-app", "--branch", "release//unsafe", "--url", "https://control.example.test/api/v1"]), /branch is invalid/);
    assert.equal(calls.filter((call) => call.path.endsWith("/github-app/import")).length, importsBeforeRejectedInput, "invalid import inputs must not reach Control");
    const callsBeforeManualBranch = calls.length;
    await assert.rejects(() => main(["git", "link", "api", "--repository-id", "42", "--branch", "release..unsafe", "--secret-stdin", "--url", "https://control.example.test/api/v1"]), /branch is invalid/);
    assert.equal(calls.length, callsBeforeManualBranch, "invalid manual branches must not read state or send a connection request");
  } finally {
    process.stdout.write = originalWrite;
    globalThis.fetch = originalFetch;
  }
});

test("manual Git webhook link keeps the secret on stdin and accepts a Core-valid branch", async () => {
  const received = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    received.push({ path: request.url, body: raw ? JSON.parse(raw) : undefined });
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/v1/state") return response.end(JSON.stringify({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development" }], resources: [], services: [{ id: "service", environmentId: "environment", name: "api", desired: "running", state: "running", containerId: null, lastError: null, operationId: null }] }));
    if (request.url === "/api/v1/git/connections") return response.end(JSON.stringify({ id: "connection", serviceId: "service", repositoryId: 42, repository: "owner/repo", branch: "release/v1", autoDeploy: true, previews: true, webhookPath: "/webhook" }));
    response.statusCode = 404;
    return response.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/v1`;
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-manual-git-"));
  const sessionFile = join(directory, "session.json");
  await writeFile(sessionFile, JSON.stringify({ url, cookie: "kp_session=test" }), "utf8");
  const child = spawn(process.execPath, [cli, "git", "link", "api", "--environment", "development", "--repository-id", "42", "--branch", "release/v1", "--secret-stdin", "--auto-deploy", "--previews", "--url", url], { cwd: directory, env: { ...process.env, KNOTPLANE_SESSION_FILE: sessionFile }, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end("stdin-only webhook secret");
  await once(child, "close");
  await new Promise((resolve) => server.close(resolve));
  assert.deepEqual(received.map((item) => item.path), ["/api/v1/state", "/api/v1/git/connections"]);
  assert.deepEqual(received[1]?.body, { serviceId: "service", repositoryId: 42, branch: "release/v1", secret: "stdin-only webhook secret", autoDeploy: true, previews: true });
});

test("Git watch CLI sends only valid exact paths and clears them with --all", async () => {
  const received = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    received.push({ path: request.url, body: raw ? JSON.parse(raw) : undefined, idempotencyKey: request.headers["idempotency-key"] });
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/v1/git/connections/11111111-1111-4111-8111-111111111111/watch-paths") return response.end(JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", serviceId: "service", repositoryId: 42, repository: "owner/repo", branch: "main", autoDeploy: true, previews: true, webhookPath: "/webhook", watchPaths: raw ? JSON.parse(raw).watchPaths : undefined }));
    response.statusCode = 404;
    return response.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/v1`;
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-git-watch-"));
  const sessionFile = join(directory, "session.json");
  await writeFile(sessionFile, JSON.stringify({ url, cookie: "kp_session=test" }), "utf8");
  const runWatch = async (...args) => {
    const child = spawn(process.execPath, [cli, "git", "watch", "11111111-1111-4111-8111-111111111111", ...args, "--url", url], { cwd: directory, env: { ...process.env, KNOTPLANE_SESSION_FILE: sessionFile }, stdio: ["ignore", "pipe", "pipe"] });
    const [code] = await once(child, "close");
    assert.equal(code, 0);
  };
  try {
    await runWatch("--paths", "apps/web,packages/common,package-lock.json");
    await runWatch("--all");
  } finally { await new Promise((resolve) => server.close(resolve)); }
  assert.deepEqual(received.map((item) => item.path), ["/api/v1/git/connections/11111111-1111-4111-8111-111111111111/watch-paths", "/api/v1/git/connections/11111111-1111-4111-8111-111111111111/watch-paths"]);
  assert.deepEqual(received.map((item) => item.body), [{ watchPaths: ["apps/web", "packages/common", "package-lock.json"] }, { watchPaths: [] }]);
  assert.equal(received.every((item) => typeof item.idempotencyKey === "string" && item.idempotencyKey.length > 0), true);
});

test("Git watch CLI rejects malformed IDs and watch paths before calling Control", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Control must not be called for invalid git watch input"); };
  const id = "11111111-1111-4111-8111-111111111111";
  const invalid = [
    ["git", "watch", "not-an-id", "--all"],
    ["git", "watch", id],
    ["git", "watch", id, "--all", "--paths", "apps/web"],
    ["git", "watch", id, "--paths", " apps/web"],
    ["git", "watch", id, "--paths", "apps//web"],
    ["git", "watch", id, "--paths", "/apps/web"],
    ["git", "watch", id, "--paths", "apps/web/"],
    ["git", "watch", id, "--paths", "apps/../web"],
    ["git", "watch", id, "--paths", "apps\\web"],
    ["git", "watch", id, "--paths", "apps/web,apps/web"],
    ["git", "watch", id, "--paths", "apps/*"],
    ["git", "watch", id, "--paths", "a".repeat(257)],
    ["git", "watch", id, "--paths", Array.from({ length: 33 }, (_, index) => `path-${index}`).join(",")],
  ];
  try {
    for (const args of invalid) await assert.rejects(() => main(args), /Usage: knotplane git watch|Use exactly one|Git watch paths|--paths must contain|--paths requires value/);
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub App CLI refuses uninstalled and ambiguous repository selections", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  process.stdout.write = () => true;
  const state = { agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development" }], resources: [], services: [{ id: "service", environmentId: "environment", name: "api", desired: "running", state: "running", containerId: null, lastError: null, operationId: null }] };
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/state")) return Response.json(state);
    if (path.endsWith("/github-app/repositories")) return Response.json({ repositories: [{ installationId: 1, repositoryId: 2, repository: "Owner/Repo", defaultBranch: "main", private: true }, { installationId: 3, repositoryId: 4, repository: "owner/repo", defaultBranch: "main", private: true }] });
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    await assert.rejects(() => main(["git", "link", "api", "--environment", "development", "--repo", "missing/repo", "--url", "https://control.example.test/api/v1"]), /not installed/);
    await assert.rejects(() => main(["git", "link", "api", "--environment", "development", "--repo", "owner/repo", "--url", "https://control.example.test/api/v1"]), /ambiguous/);
  } finally {
    process.stdout.write = originalWrite;
    globalThis.fetch = originalFetch;
  }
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

test("generate emits only an allowed typed RPC client and never runtime credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-rpc-generated-"));
  const config = {
    name: "rpc-graph",
    services: {
      bot: { image: "bot:local", rpc: { port: 3100, versions: { v1: { getGuild: { input: ["string"], output: { nullable: { object: { id: "string" } } }, routing: ["route"] }, privateMethod: { input: [], output: "null" } } } } },
      api: { kind: "web", image: "api:local", port: 3000, rpcBindings: { BOT: { service: "bot", version: "v1", methods: ["getGuild"] } } },
    },
  };
  await writeFile(join(directory, "knotplane.config.json"), JSON.stringify(config), "utf8");
  runCli(directory, "generate", "knotplane.config.json", "--service", "api", "--out", "rpc.generated.ts");
  const generated = await readFile(join(directory, "rpc.generated.ts"), "utf8");
  assert.match(generated, /import \{ rpcClient \} from "@knotplane\/rpc"/);
  assert.match(generated, /"BOT": rpcClient\("BOT", \{ service: "bot", version: "v1", methods:/);
  assert.match(generated, /getGuild/);
  assert.doesNotMatch(generated, /privateMethod/);
  assert.doesNotMatch(generated, /KNOTPLANE_RPC|auditKey|"keys"/);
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

test("deploy applies an acyclic RPC provider and caller as one Change in development", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-rpc-deploy-"));
  const file = join(directory, "knotplane.config.json");
  await writeFile(file, JSON.stringify({
    name: "rpc-graph",
    environment: "development",
    services: {
      bot: { image: "bot:local", rpc: { port: 3100, versions: { v1: { getGuild: { input: ["string"], output: "null" } } } } },
      api: { kind: "web", image: "api:local", port: 3000, rpcBindings: { BOT: { service: "bot", version: "v1", methods: ["getGuild"] } } },
    },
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
        : { agentOnline: true, projects: [{ id: "project", name: "rpc-graph" }], environments: [], resources: [], services: [] });
    }
    if (url.pathname.endsWith("/projects")) return Response.json({ id: "project", name: "rpc-graph" });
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
    assert.deepEqual(plan.services.map((service) => service.name), ["bot", "api"]);
    assert.equal(plan.services.find((service) => service.name === "bot").rpc.port, 3100);
    assert.deepEqual(plan.services.find((service) => service.name === "api").rpcBindings, { BOT: { service: "bot", version: "v1", methods: ["getGuild"] } });
    assert.equal(calls.some((call) => call.path.includes("/services")), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("protected RPC binding removal stages one Change without applying it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-rpc-protected-"));
  const file = join(directory, "knotplane.config.json");
  await writeFile(file, JSON.stringify({
    name: "rpc-prod",
    environment: "production",
    services: { api: { kind: "web", image: "api:local", port: 3000, rpcBindings: {} } },
  }), "utf8");
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, body: options.body });
    if (url.pathname.endsWith("/state")) return Response.json({ agentOnline: true, projects: [{ id: "project", name: "rpc-prod" }], environments: [{ id: "environment", projectId: "project", name: "production", protected: true }], resources: [], services: [] });
    if (url.pathname.endsWith("/changes")) return Response.json({ id: "change", environmentId: "environment", status: "awaiting_approval", baseRevision: "base", specHash: "hash", expiresAt: 1, items: [] });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["deploy", file, "--url", "http://control.test/api/v1"]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/v1/state", "/api/v1/state", "/api/v1/changes"]);
    assert.deepEqual(JSON.parse(calls[2].body).services[0].rpcBindings, {});
  } finally { globalThis.fetch = originalFetch; }
});

test("HTTP-only deploy remains direct and preserves omitted existing RPC declarations", async () => {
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
      return Response.json({ agentOnline: true, projects: stateCalls > 1 ? [{ id: "project", name: "hooks" }] : [], environments: stateCalls > 2 ? [{ id: "environment", projectId: "project", name: "development", protected: false }] : [], resources: [], services: stateCalls > 2 ? [{ id: "service", environmentId: "environment", name: "api", rpc: { port: 3100, versions: { v1: { getStats: { input: [], output: "null" } } } }, desired: "running", state: "running", containerId: "container", lastError: null, operationId: null }] : [] });
    }
    if (url.pathname.endsWith("/projects")) return Response.json({ id: "project", name: "hooks" });
    if (url.pathname.endsWith("/environments")) return Response.json({ id: "environment", projectId: "project", name: "development", protected: false });
    if (url.pathname.endsWith("/services/service/deploy")) return Response.json({ serviceId: "service", operationId: "operation" });
    if (url.pathname.endsWith("/operations/operation")) return Response.json({ id: "operation", serviceId: "service", state: "succeeded", error: null });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    await main(["deploy", file, "--url", "http://control.test/api/v1"]);
    const deployment = calls.find((call) => call.path.endsWith("/services/service/deploy"));
    assert.deepEqual(JSON.parse(deployment.body).preDeploy, []);
    assert.equal(Object.hasOwn(JSON.parse(deployment.body), "rpc"), false);
    assert.equal(Object.hasOwn(JSON.parse(deployment.body), "rpcBindings"), false);
    assert.equal(calls.some((call) => call.path.endsWith("/changes")), false);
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

test("Platform client keeps approval explicit and capability calls omit owner cookies", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    calls.push({ url: String(input), headers: new Headers(options.headers), body: options.body });
    if (calls.length === 1) return Response.json({ approvalRequired: true, approval: { id: "approval", specHash: "hash", expiresAt: 9 } }, { status: 202 });
    return Response.json({ id: "queue", status: "ready" });
  };
  try {
    const owner = new ControlClient("http://control.test/api/v1");
    const pending = await owner.platform("queues", "create", { environmentId: "environment", groupId: "group", name: "jobs" });
    assert.equal(pending.approvalRequired, true);
    const capability = new PlatformCapabilityClient("http://control.test/api/v1", { token: `kp_cap_${"a".repeat(32)}`, audience: "app", environmentId: "environment", groupId: "group" });
    await capability.call("queues", "list");
    assert.match(calls[0].url, /\/api\/v1\/platform\/queues\/create$/);
    assert.equal(calls[1].headers.get("authorization"), `Bearer kp_cap_${"a".repeat(32)}`);
    assert.equal(calls[1].headers.get("cookie"), null);
    assert.deepEqual(JSON.parse(calls[1].body), { environmentId: "environment", groupId: "group", audience: "app" });
  } finally { globalThis.fetch = originalFetch; }
});

test("platform CLI resolves an environment and prints an approval command without applying it", async () => {
  const originalFetch = globalThis.fetch;
  const lines = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = (value) => { lines.push(String(value)); return true; };
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/state")) return Response.json({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "production", protected: true }], resources: [], services: [] });
    if (path.endsWith("/platform/queues/create")) return Response.json({ approvalRequired: true, approval: { id: "approval", specHash: "hash", expiresAt: 9 } }, { status: 202 });
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    await main(["queue", "create", "--environment", "production", "--project", "sample", "--data", '{"name":"jobs"}', "--url", "http://control.test/api/v1"]);
    assert.match(lines.join(""), /--approval-id approval --approval-hash hash/);
  } finally { globalThis.fetch = originalFetch; process.stdout.write = originalWrite; }
});

test("platform CLI accepts the underscore RPC planner action", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const lines = [];
  process.stdout.write = (value) => { lines.push(String(value)); return true; };
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/state")) return Response.json({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development", protected: false }], resources: [], services: [] });
    if (path.endsWith("/platform/mcp/ai_propose")) {
      assert.deepEqual(JSON.parse(options.body), { environmentId: "environment", request: "create valkey resource ai-cache" });
      return Response.json({ id: "change", status: "validated" });
    }
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    await main(["platform", "mcp", "ai_propose", "--environment", "development", "--project", "sample", "--data", '{"request":"create valkey resource ai-cache"}', "--url", "http://control.test/api/v1"]);
    assert.match(lines.join(""), /"validated"/);
  } finally { globalThis.fetch = originalFetch; process.stdout.write = originalWrite; }
});

test("RPC CLI plans declarations and reads receiver usage without direct mutation", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const lines = [];
  process.stdout.write = (value) => { lines.push(String(value)); return true; };
  globalThis.fetch = async (input, options = {}) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/state")) return Response.json({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development", protected: false }], resources: [], services: [{ id: "service", environmentId: "environment", name: "api", desired: "running", state: "running", containerId: null, lastError: null, operationId: null }] });
    if (path.endsWith("/services/service/rpc/plan")) {
      assert.deepEqual(JSON.parse(options.body), { rpc: null, rpcBindings: null });
      return Response.json({ id: "change", status: "validated" });
    }
    if (path.endsWith("/services/service/rpc/usage")) return Response.json({ items: [{ caller: "api", target: "bot", version: "v1", method: "getGuild", outcome: "ok", count: 1, durationMs: 4 }] });
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    await main(["rpc", "plan", "api", "--environment", "development", "--project", "sample", "--data", '{"rpc":null,"rpcBindings":null}', "--url", "http://control.test/api/v1"]);
    await main(["rpc", "usage", "api", "--environment", "development", "--project", "sample", "--url", "http://control.test/api/v1"]);
    assert.match(lines.join(""), /getGuild/);
  } finally { globalThis.fetch = originalFetch; process.stdout.write = originalWrite; }
});

test("CLI forwards sandbox artifacts, explicit session previews, and app-tool aliases", async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  const calls = [];
  process.stdout.write = () => true;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path: url.pathname, body });
    if (url.pathname.endsWith("/state")) return Response.json({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development", protected: false }], resources: [], services: [] });
    if (url.pathname.endsWith("/sessions/sandbox")) return Response.json({ id: "run", status: "succeeded", startedAt: 1, completedAt: 2, durationMs: 1, output: { command: ["npm", "run", "build"], stdout: "", exitCode: 0, artifactPath: "sandbox-results/run.log", artifacts: ["dist/index.html"] }, error: null });
    if (url.pathname.endsWith("/sessions/preview")) return Response.json({ sessionId: "session", siteId: "site", revision: 1, urlPath: "/sites/site/", expiresAt: 9 });
    if (url.pathname.endsWith("/app-tools/list")) return Response.json([]);
    if (url.pathname.endsWith("/app-tools/create")) return Response.json({ id: "tool", status: "active" });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try {
    const common = ["--environment", "development", "--project", "sample", "--url", "http://control.test/api/v1"];
    await main(["sandbox", ...common, "--data", '{"sessionId":"session","command":["npm","run","build"]}']);
    await main(["sandbox", ...common, "--data", '{"sessionId":"session","command":["npm","run","build"],"artifacts":["dist/index.html"]}']);
    await main(["session", "preview", ...common, "--data", '{"sessionId":"session","paths":["dist/index.html"]}']);
    await main(["tool", "list", ...common]);
    await main(["app-tool", "create", ...common, "--data", '{"name":"guild-read","workerId":"worker","targetDomain":"documents","targetAction":"get","targetResourceId":"documents","expiresAt":1893456000000}']);
    const requests = calls.filter((call) => call.path.includes("/platform/"));
    assert.deepEqual(requests.map((call) => call.path), [
      "/api/v1/platform/sessions/sandbox", "/api/v1/platform/sessions/sandbox", "/api/v1/platform/sessions/preview", "/api/v1/platform/app-tools/list", "/api/v1/platform/app-tools/create",
    ]);
    assert.deepEqual(requests[0].body.artifacts, []);
    assert.deepEqual(requests[1].body.artifacts, ["dist/index.html"]);
    assert.deepEqual(requests[2].body.paths, ["dist/index.html"]);
    assert.equal(requests.every((call) => call.body.environmentId === "environment"), true);
  } finally {
    process.stdout.write = originalWrite;
    globalThis.fetch = originalFetch;
  }
});

test("MCP CLI defaults to read-only tools and forwards only declared inspect calls", async () => {
  const received = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    received.push({ method: request.method, path: request.url, body });
    const send = (value) => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value)); };
    if (request.url === "/api/v1/state") return send({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development" }], resources: [], services: [] });
    if (request.url === "/api/v1/platform/mcp/list") return send([
      { name: "knotplane_environment_inspect", description: "Environment", action: "environment.inspect", readOnly: true },
      { name: "knotplane_services_list", description: "Services", action: "services.list", readOnly: true },
      { name: "knotplane_resources_list", description: "Resources", action: "resources.list", readOnly: true },
      { name: "knotplane_changes_plan", description: "Plan", action: "changes.plan", readOnly: false },
    ]);
    if (request.url === "/api/v1/platform/mcp/inspect") return send({ resources: [] });
    response.statusCode = 404;
    return send({ error: "not found" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/v1`;
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-mcp-"));
  const sessionFile = join(directory, "session.json");
  await writeFile(sessionFile, JSON.stringify({ url, cookie: "kp_session=test" }), "utf8");
  const child = spawn(process.execPath, [cli, "mcp", "--environment", "development", "--project", "sample", "--url", url], {
    cwd: directory,
    env: { ...process.env, KNOTPLANE_SESSION_FILE: sessionFile },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.stdin.end([
    JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "knotplane_resources_list", arguments: {} } }),
    JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "knotplane_changes_plan", arguments: {} } }),
  ].join("\n") + "\n");
  await once(child, "close");
  await new Promise((resolve) => server.close(resolve));
  assert.equal(stderr, "");
  const replies = stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.match(replies.find((reply) => reply.id === 0).error.message, /notifications\/initialized/);
  const listed = replies.find((reply) => reply.id === 2).result.tools;
  assert.deepEqual(listed.map((tool) => tool.name), ["knotplane_environment_inspect", "knotplane_services_list", "knotplane_resources_list"]);
  assert.deepEqual(replies.find((reply) => reply.id === 3).result.content[0], { type: "text", text: JSON.stringify({ resources: [] }, null, 2) });
  assert.match(replies.find((reply) => reply.id === 4).error.message, /Unknown Knotplane MCP tool/);
  assert.equal(received.filter((entry) => entry.path === "/api/v1/platform/mcp/inspect").length, 1);
  assert.equal(received.some((entry) => entry.path === "/api/v1/platform/mcp/propose"), false);
});

test("MCP AI change planning is opt-in and validates its one request field", async () => {
  const received = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    received.push({ path: request.url, body });
    const send = (value) => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value)); };
    if (request.url === "/api/v1/state") return send({ agentOnline: true, projects: [{ id: "project", name: "sample" }], environments: [{ id: "environment", projectId: "project", name: "development" }], resources: [], services: [] });
    if (request.url === "/api/v1/platform/mcp/list") return send([{ name: "knotplane_ai_changes_plan", description: "AI", action: "ai.propose", readOnly: false }]);
    if (request.url === "/api/v1/platform/mcp/ai_propose") return send({ id: "change", status: "validated" });
    response.statusCode = 404; return send({ error: "not found" });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/v1`;
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-ai-mcp-"));
  const sessionFile = join(directory, "session.json"); await writeFile(sessionFile, JSON.stringify({ url, cookie: "kp_session=test" }), "utf8");
  const child = spawn(process.execPath, [cli, "mcp", "--environment", "development", "--project", "sample", "--allow-propose", "--url", url], { cwd: directory, env: { ...process.env, KNOTPLANE_SESSION_FILE: sessionFile }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = ""; child.stdout.setEncoding("utf8"); child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stdin.end([
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "knotplane_ai_changes_plan", arguments: { request: "create postgresql resource reports" } } }),
    JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "knotplane_ai_changes_plan", arguments: { request: "secret value" } } }),
  ].join("\n") + "\n");
  await once(child, "close"); await new Promise((resolve) => server.close(resolve));
  const replies = stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(replies.find((reply) => reply.id === 2).result.tools[0].inputSchema.required, ["request"]);
  assert.match(replies.find((reply) => reply.id === 4).error.message, /secret material/);
  assert.equal(received.filter((entry) => entry.path === "/api/v1/platform/mcp/ai_propose").length, 1);
  assert.deepEqual(received.find((entry) => entry.path === "/api/v1/platform/mcp/ai_propose").body, { environmentId: "environment", request: "create postgresql resource reports" });
});
