import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { resolveService } from "../packages/cli/dist/main.js";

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
