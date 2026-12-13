/**
 * Opt-in Docker E2E for the P2 SDK/CLI surface. It only accepts a dedicated
 * loopback Compose stack, uses a fresh project/environment/group, and never
 * emits the owner password or session cookie.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, lstat, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ControlClient, isPlatformApprovalRequired } from "../packages/sdk/dist/index.js";

const execFileAsync = promisify(execFile);
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = resolve(workspace, "packages/cli/dist/main.js");
const enabled = process.env.KNOTPLANE_E2E === "1";
const timeoutMs = 180_000;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for live platform verification`);
  return value;
}

function liveConfig() {
  if (process.env.KNOTPLANE_E2E !== "1") throw new Error("KNOTPLANE_E2E=1 is required for live platform verification");
  const composeProject = required("KNOTPLANE_E2E_COMPOSE_PROJECT");
  if (!/^knotplane-e2e-(?:[a-z0-9][a-z0-9_-]*)?$/.test(composeProject))
    throw new Error("KNOTPLANE_E2E_COMPOSE_PROJECT must name a dedicated knotplane-e2e-* project");
  let controlUrl;
  try { controlUrl = new URL(required("KNOTPLANE_E2E_URL")); }
  catch { throw new Error("KNOTPLANE_E2E_URL must be a valid loopback URL"); }
  if (!/^https?:$/.test(controlUrl.protocol) || !/^(?:127\.0\.0\.1|localhost|::1)$/.test(controlUrl.hostname) || controlUrl.username || controlUrl.password || controlUrl.search || controlUrl.hash)
    throw new Error("KNOTPLANE_E2E_URL must be an unauthenticated loopback HTTP(S) URL");
  if (!/\/api\/v1\/?$/.test(controlUrl.pathname)) throw new Error("KNOTPLANE_E2E_URL must end in /api/v1/");
  return { composeProject, controlUrl: controlUrl.toString().replace(/\/$/, ""), passwordFile: required("KNOTPLANE_E2E_PASSWORD_FILE") };
}

async function ownerPassword(passwordFile) {
  const location = isAbsolute(passwordFile) ? passwordFile : resolve(workspace, passwordFile);
  const outside = relative(workspace, location);
  if (!outside || !outside.startsWith("..")) throw new Error("KNOTPLANE_E2E_PASSWORD_FILE must be outside this repository");
  const details = await lstat(location);
  if (!details.isFile() || details.isSymbolicLink() || (details.mode & 0o777) !== 0o600)
    throw new Error("KNOTPLANE_E2E_PASSWORD_FILE must be a regular mode-0600 file");
  const password = await readFile(location, "utf8");
  if (password.length < 12 || password.length > 1024 || /[\r\n]/.test(password)) throw new Error("KNOTPLANE_E2E_PASSWORD_FILE is invalid");
  return password;
}

function value(result) {
  if (isPlatformApprovalRequired(result)) throw new Error("The disposable E2E environment unexpectedly required approval");
  return result;
}

async function assertComposeProject(composeProject) {
  try {
    const { stdout } = await execFileAsync("docker", ["compose", "-p", composeProject, "ps", "--format", "json"], { timeout: 20_000, maxBuffer: 128 * 1024 });
    if (!stdout.trim()) throw new Error("not running");
  } catch {
    throw new Error("KNOTPLANE_E2E_COMPOSE_PROJECT is not a running dedicated Compose stack");
  }
}

async function runCli(args, sessionFile, controlUrl, input) {
  try {
    return execFileSync(process.execPath, [cli, ...args, "--url", controlUrl], {
      cwd: workspace,
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      input,
      env: { ...process.env, KNOTPLANE_SESSION_FILE: sessionFile },
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    // CLI stderr can contain an operator-provided URL. Do not relay it from an E2E test.
    throw new Error("Knotplane CLI action failed");
  }
}

function json(output, label) {
  try { return JSON.parse(output); }
  catch { throw new Error(`${label} did not return JSON`); }
}

test("live P2 SDK and CLI resources stay isolated and clean up their group", { skip: !enabled }, async () => {
  const config = liveConfig();
  await assertComposeProject(config.composeProject);
  const password = await ownerPassword(config.passwordFile);
  const sessionDirectory = await mkdtemp(resolve(tmpdir(), "knotplane-sdk-e2e-"));
  const sessionFile = resolve(sessionDirectory, "cli-session.json");
  const suffix = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const client = new ControlClient(config.controlUrl);

  try {
    await client.login(password);
    // The actual CLI has its own owner session; the SDK session remains separate.
    await runCli(["login", "--password-stdin"], sessionFile, config.controlUrl, password);

    const project = await client.createProject(`sdk-e2e-${suffix}`);
    const environment = await client.createEnvironment(project.id, `development-${suffix}`, { protected: false });
    const group = await client.createGroup(environment.id, { name: `sdk-e2e-${suffix}`, maxResources: 20 });
    const scope = { environmentId: environment.id, groupId: group.id };
    const resources = client.platformResources(scope);

    const database = value(await client.platform("databases", "create", { ...scope, name: "records" }));
    await value(resources.databases.createTable({ resourceId: database.id, table: "orders", schema: { total: "number" }, indexes: ["total"] }));
    await value(resources.databases.putRow({ resourceId: database.id, table: "orders", id: "order-1", value: { total: 42 } }));
    const rows = value(await resources.databases.queryRows({ resourceId: database.id, table: "orders", where: { total: 42 } }));
    assert.equal(rows.length, 1, "Micro DB must stay usable through the typed SDK");

    const documents = value(await client.platform("documents", "create", { ...scope, name: "documents" }));
    const workerCode = Buffer.from("async () => ({ value: null })").toString("base64url");
    const worker = value(await client.platform("workers", "create", { ...scope, name: "reader", trusted: true, code: workerCode, expiresInSeconds: 300 }));
    value(await resources.tools.create({ name: "document-read", workerId: worker.id, targetDomain: "documents", targetAction: "get", targetResourceId: documents.id, expiresAt: Date.now() + 180_000 }));

    const session = value(await client.platform("sessions", "create", { ...scope, name: "sandbox", expiresInSeconds: 300 }));
    await value(resources.sessions.files({ sessionId: session.id, fileAction: "write", path: "package.json", content: JSON.stringify({ scripts: { build: "node build.mjs" } }) }));
    await value(resources.sessions.files({ sessionId: session.id, fileAction: "write", path: "build.mjs", content: 'import { writeFileSync } from "node:fs"; writeFileSync("index.html", "<main>SDK E2E</main>");' }));

    const noArtifactRun = value(await resources.sessions.sandbox({ sessionId: session.id, command: ["npm", "run", "build"], timeoutMs: 30_000 }));
    assert.equal(noArtifactRun.status, "succeeded", "artifact-less sandbox must retain SDK compatibility");
    assert.deepEqual(noArtifactRun.output?.artifacts, []);
    assert.match(noArtifactRun.output?.artifactPath ?? "", /^sandbox-results\//);

    const sandboxOutput = await runCli([
      "sandbox", "--environment", environment.id, "--group", group.id,
      "--data", JSON.stringify({ sessionId: session.id, command: ["npm", "run", "build"], artifacts: ["index.html"], timeoutMs: 30_000 }),
    ], sessionFile, config.controlUrl);
    const artifactRun = json(sandboxOutput, "sandbox");
    assert.equal(artifactRun.status, "succeeded");
    assert.deepEqual(artifactRun.output.artifacts, ["index.html"]);
    assert.match(artifactRun.output.artifactPath, /^sandbox-results\//);

    const previewOutput = await runCli([
      "session", "preview", "--environment", environment.id, "--group", group.id,
      "--data", JSON.stringify({ sessionId: session.id, paths: ["index.html"] }),
    ], sessionFile, config.controlUrl);
    const preview = json(previewOutput, "preview");
    assert.equal(preview.sessionId, session.id);
    assert.match(preview.urlPath, /^\/sites\//);

    const sdkUsage = value(await resources.sessions.usageReport({ sessionId: session.id, limit: 10 }));
    assert.ok(sdkUsage.runs >= 2, "SDK usage report must include both sandbox runs");
    const usageOutput = await runCli([
      "platform", "usage", "report", "--environment", environment.id, "--group", group.id,
      "--data", JSON.stringify({ sessionId: session.id, limit: 10 }),
    ], sessionFile, config.controlUrl);
    assert.ok(json(usageOutput, "usage report").runs >= 2, "CLI usage/report must include sandbox runs");

    const toolsOutput = await runCli(["tool", "list", "--environment", environment.id, "--group", group.id], sessionFile, config.controlUrl);
    assert.equal(json(toolsOutput, "tool list").some((tool) => tool.name === "document-read"), true);

    await runCli(["group", "delete", "--environment", environment.id, "--data", JSON.stringify({ id: group.id })], sessionFile, config.controlUrl);
    const groups = await client.listGroups(environment.id);
    assert.equal(groups.some((item) => item.id === group.id), false, "group must be removed after its cleanup lifecycle");
    await assert.rejects(client.platform("databases", "list", { ...scope }), /Group|group|unavailable/);
  } finally {
    await rm(sessionDirectory, { recursive: true, force: true });
  }
});
