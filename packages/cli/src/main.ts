#!/usr/bin/env node
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createConnection } from "node:net";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { validateProject } from "@knotplane/config";
import type { ChangeRequest, Environment, ProjectDefinition, ProjectState } from "@knotplane/core";
import { ControlClient, isPlatformApprovalRequired, KnotplaneApiError, type ControlState, type GitHubAppRepository, type PlatformDomain, type PlatformRequest, type ServiceDeployment, type ServiceRPCPlan } from "@knotplane/sdk";

type ParsedArgs = { command: string | undefined; positionals: string[]; flags: Map<string, string | true> };
type SessionFile = { url: string; cookie: string };
type LinkFile = { version: 1; controlUrl: string; projectId: string; environmentId: string; project: string; environment: string };
type EnvironmentSnapshot = {
  format: "knotplane.environment/v1";
  project: string;
  environment: string;
  exportedAt: string;
  variables: { project: string[]; environment: string[] };
};
type ExportedConfiguration = {
  name: string;
  environment: string;
  resources: Record<string, { type: string; name: string }>;
  services: Record<string, Record<string, unknown>>;
};
const serviceNamePattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/;
const importedServiceNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const githubRepositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const gitBranchPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const gitSubdirectoryPattern = /^(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]{1,160}$/;
const domainPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const connectionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  switch (args.command) {
    case "init": await commandInit(args); return;
    case "dev": await commandDev(args); return;
    case "link": await commandLink(args); return;
    case "env": await commandEnvironment(args); return;
    case "export": await commandExport(args); return;
    case "import": await commandImport(args); return;
    case "drift": await commandDrift(args); return;
    case "login": await commandLogin(args); return;
    case "logout": await commandLogout(args); return;
    case "team": await commandTeam(args); return;
    case "metrics": case "audit": case "otlp": await commandObservability(args); return;
    case "state": await commandState(args); return;
    case "plan": await commandPlan(args); return;
    case "deploy": await commandDeploy(args); return;
    case "logs": await commandLogs(args); return;
    case "rollback": await commandRollback(args); return;
    case "restart": await commandRestart(args); return;
    case "console": await commandServiceConsole(args); return;
    case "tunnel": await commandServiceTunnel(args); return;
    case "backup": await commandBackup(args); return;
    case "backups": await commandBackups(args); return;
    case "volume-backups": await commandServiceVolumeBackups(args); return;
    case "restore": await commandRestore(args); return;
    case "changes": await commandChanges(args); return;
    case "sync": await commandSync(args); return;
    case "variables": await commandVariables(args); return;
    case "preview": await commandPreview(args); return;
    case "close": await commandClose(args); return;
    case "git": await commandGit(args); return;
    case "rpc": await commandRPC(args); return;
    case "platform": await commandPlatform(args); return;
    case "group": await commandPlatformAlias(args, "groups"); return;
    case "grant": await commandPlatformAlias(args, "grants"); return;
    case "queue": await commandPlatformAlias(args, "queues"); return;
    case "cron": await commandPlatformAlias(args, "cron"); return;
    case "mail": await commandPlatformAlias(args, "mail"); return;
    case "secrets": await commandSecrets(args); return;
    case "flags": await commandPlatformAlias(args, "flags"); return;
    case "s3": await commandPlatformAlias(args, "s3"); return;
    case "access": await commandPlatformAlias(args, "access"); return;
    case "rate-limits": await commandPlatformAlias(args, "rate-limits"); return;
    case "http-cache": await commandPlatformAlias(args, "http-cache"); return;
    case "streams": await commandPlatformAlias(args, "streams"); return;
    case "pipelines": await commandPlatformAlias(args, "pipelines"); return;
    case "analytics": await commandPlatformAlias(args, "analytics"); return;
    case "ai": await commandPlatformAlias(args, "ai-gateway"); return;
    case "vectors": await commandPlatformAlias(args, "vectors"); return;
    case "images": await commandPlatformAlias(args, "images"); return;
    case "browser": await commandPlatformAlias(args, "browser"); return;
    case "template": await commandPlatformAlias(args, "templates"); return;
    case "database": await commandPlatformAlias(args, "databases"); return;
    case "document": await commandPlatformAlias(args, "documents"); return;
    case "bucket": await commandPlatformAlias(args, "buckets"); return;
    case "site": await commandPlatformAlias(args, "sites"); return;
    case "snapshot": await commandPlatformAlias(args, "snapshots"); return;
    case "worker": await commandPlatformAlias(args, "workers"); return;
    case "session": await commandPlatformAlias(args, "sessions"); return;
    case "function": await commandPlatformAlias(args, "functions"); return;
    case "workflow": await commandPlatformAlias(args, "workflows"); return;
    case "actor": await commandPlatformAlias(args, "actors"); return;
    case "scale": await commandPlatformAlias(args, "scale"); return;
    case "tool": case "app-tool": await commandPlatformAlias(args, "app-tools"); return;
    case "recovery": await commandRecovery(args); return;
    case "mcp": await commandMcp(args); return;
    case "sandbox": await commandPlatformRequest(args, "sessions", "sandbox", args.positionals); return;
    case "usage": await commandPlatformRequest(args, "usage", "list", args.positionals); return;
    case "generate": await commandGenerate(args); return;
    case "help": case undefined: printHelp(); return;
    default: throw new Error(`Unknown command: ${args.command}`);
  }
}

function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index];
    if (item?.startsWith("--")) {
      const [key, inlineValue] = item.slice(2).split("=", 2);
      if (!key) throw new Error("Invalid flag");
      if (inlineValue !== undefined) flags.set(key, inlineValue);
      else if (rest[index + 1] && !rest[index + 1]?.startsWith("--")) { flags.set(key, rest[index + 1] as string); index += 1; }
      else flags.set(key, true);
    } else if (item) positionals.push(item);
  }
  return { command, positionals, flags };
}

function getFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  if (value === true) throw new Error(`--${name} requires a value`);
  return value;
}

function hasFlag(args: ParsedArgs, name: string): boolean { return args.flags.get(name) === true; }

function controlUrl(args: ParsedArgs): string {
  return getFlag(args, "url") ?? process.env.KNOTPLANE_URL ?? "http://127.0.0.1:4310/api/v1";
}

function sessionPath(): string {
  if (process.env.KNOTPLANE_SESSION_FILE) return resolve(process.env.KNOTPLANE_SESSION_FILE);
  const configRoot = process.env.XDG_CONFIG_HOME ? resolve(process.env.XDG_CONFIG_HOME) : resolve(homedir(), ".config");
  return resolve(configRoot, "knotplane", "session.json");
}

async function readSession(url: string): Promise<string | null> {
  try {
    const content = JSON.parse(await readFile(sessionPath(), "utf8")) as Partial<SessionFile>;
    return content.url === url && typeof content.cookie === "string" ? content.cookie : null;
  } catch { return null; }
}

async function writeSession(url: string, cookie: string | null): Promise<void> {
  const path = sessionPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  if (cookie) {
    await writeFile(path, JSON.stringify({ url, cookie }) + "\n", { encoding: "utf8", mode: 0o600 });
    await chmod(path, 0o600);
  } else {
    await writeFile(path, "{}\n", { encoding: "utf8", mode: 0o600 });
    await chmod(path, 0o600);
  }
}

async function clientFor(args: ParsedArgs): Promise<ControlClient> {
  const url = controlUrl(args);
  const client = new ControlClient(url, { load: () => readSession(url), save: (cookie) => writeSession(url, cookie) });
  await client.restoreSession();
  return client;
}

async function commandInit(args: ParsedArgs): Promise<void> {
  const target = resolve(process.cwd(), getFlag(args, "file") ?? "knotplane.config.json");
  const initial = {
    name: "my-project",
    environment: "production",
    resources: { DB: { type: "postgresql" }, CACHE: { type: "valkey" } },
    services: {
      web: { kind: "web", image: "nginx:alpine", port: 80, domains: ["app.localhost"], bindings: { DB: "DB", CACHE: "CACHE" }, variables: { NODE_ENV: "production" } }
    }
  };
  try { await readFile(target); throw new Error(`${target} already exists`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  await writeFile(target, JSON.stringify(initial, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  process.stdout.write(`Created ${target}\n`);
}

/**
 * Verifies a configuration for local development without contacting a remote
 * Control Plane. A remote Control URL is deliberately opt-in because `dev`
 * should never turn a local edit into a production deployment.
 */
async function commandDev(args: ParsedArgs): Promise<void> {
  const allowed = new Set(["file", "url", "remote", "run", "command-json", "service", "cwd"]);
  for (const flag of args.flags.keys()) if (!allowed.has(flag)) throw new Error(`Unknown dev option: --${flag}`);
  if (args.positionals.length > 0) throw new Error("Usage: knotplane dev [--file knotplane.config.json] [--url http://127.0.0.1:4310/api/v1] [--remote] [--run --command-json '[\"npm\",\"run\",\"dev\"]']");
  const file = resolve(process.cwd(), getFlag(args, "file") ?? "knotplane.config.json");
  const project = await loadProject({ ...args, positionals: [file] });
  const url = getFlag(args, "url") ?? "http://127.0.0.1:4310/api/v1";
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("--url must be an absolute HTTP(S) Control URL"); }
  const local = parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1");
  if (!local && !hasFlag(args, "remote")) throw new Error("knotplane dev accepts a loopback Control URL. Pass --remote explicitly to use a remote Control Plane.");
  const manifest = {
    format: "knotplane.dev/v1",
    config: file,
    controlUrl: parsed.toString().replace(/\/$/, ""),
    remote: !local,
    project: project.name,
    environment: project.environment ?? "development",
  };
  const directory = resolve(process.cwd(), ".knotplane");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(resolve(directory, "dev.json"), JSON.stringify(manifest, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(resolve(directory, "dev.json"), 0o600);
  if (!hasFlag(args, "run")) {
    if (getFlag(args, "command-json") !== undefined || getFlag(args, "service") !== undefined || getFlag(args, "cwd") !== undefined) throw new Error("--command-json, --service, and --cwd require --run");
    process.stdout.write(`Prepared ${manifest.remote ? "explicit remote" : "local"} development manifest for ${manifest.project}/${manifest.environment}. No deployment was created.\n`);
    return;
  }
  const command = parseDevCommand(getFlag(args, "command-json"));
  const service = selectConfigService(project, getFlag(args, "service"));
  const projectRoot = dirname(file);
  const requestedCwd = getFlag(args, "cwd") ?? ".";
  const childCwd = resolve(projectRoot, requestedCwd);
  if (childCwd !== projectRoot && !childCwd.startsWith(projectRoot + "/")) throw new Error("--cwd must remain inside the configuration directory");
  const environment = localDevelopmentEnvironment(project, service);
  const executable = command[0];
  if (!executable) throw new Error("Local development command needs an executable");
  process.stdout.write(`Running ${executable} locally for ${manifest.project}/${manifest.environment}. No Control Plane request will be made.\n`);
  // The node declarations intersect the `stdio: "inherit"` overloads on
  // newer TypeScript versions; retain the common ChildProcess event surface.
  const child = spawn(executable, command.slice(1), { cwd: childCwd, env: { ...process.env, ...environment }, stdio: "inherit" }) as import("node:child_process").ChildProcess;
  const code = await new Promise<number | null>((done, reject) => { child.once("error", reject); child.once("exit", done); });
  if (code !== 0) throw new Error(`Local development command exited with ${code ?? "signal"}`);
}

function parseDevCommand(raw: string | undefined): string[] {
  if (!raw) throw new Error("knotplane dev --run requires --command-json '[\"program\",\"arg\"]'");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("--command-json must be a JSON argv array"); }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 64 || parsed.some((value) => typeof value !== "string" || !value || value.length > 1024 || value.includes("\0") || value.includes("\n") || value.includes("\r"))) throw new Error("--command-json must be a safe argv array");
  return parsed as string[];
}

function localDevelopmentEnvironment(project: ProjectDefinition, service: ProjectDefinition["services"][string]): Record<string, string> {
  const resources = project.resources ?? {};
  const manifest: Record<string, string> = {};
  const values: Record<string, string> = {};
  for (const [alias, logicalName] of Object.entries(service.bindings ?? {})) {
    if (typeof logicalName !== "string") continue;
    const resource = resources[logicalName];
    if (!resource) throw new Error(`Binding ${alias} does not resolve to a resource`);
    manifest[alias] = resource.type;
    const database = resource.name ?? defaultResourceName(logicalName);
    if (resource.type === "postgresql") values[alias] = `postgresql://knotplane:local@127.0.0.1:5432/${database}`;
    else if (resource.type === "valkey") values[alias] = "redis://127.0.0.1:6379/0";
    else if (resource.type === "mysql" || resource.type === "mariadb") values[alias] = `mysql://knotplane:local@127.0.0.1:3306/${database}`;
    else throw new Error(`Local development has no mock URL for resource type ${resource.type}`);
  }
  return { KNOTPLANE_DEV: "1", KNOTPLANE_BINDINGS: JSON.stringify(manifest), KNOTPLANE_DEV_BINDINGS: JSON.stringify(manifest), ...values };
}

function linkPath(cwd = process.cwd()): string { return resolve(cwd, ".knotplane", "link.json"); }

async function commandLink(args: ParsedArgs): Promise<void> {
  const allowed = new Set(["project", "environment", "url"]);
  for (const flag of args.flags.keys()) if (!allowed.has(flag)) throw new Error(`Unknown link option: --${flag}`);
  if (args.positionals.length > 0) throw new Error("Usage: knotplane link --project <name-or-id> --environment <name-or-id> [--url URL]");
  const projectSelector = getFlag(args, "project");
  const environmentSelector = getFlag(args, "environment");
  if (!projectSelector || !environmentSelector) throw new Error("knotplane link requires --project and --environment");
  const client = await clientFor(args);
  const state = await client.state();
  const project = selectProject(state, projectSelector);
  const environment = selectEnvironment(state, environmentSelector, project.id);
  const file: LinkFile = { version: 1, controlUrl: controlUrl(args), projectId: project.id, environmentId: environment.id, project: project.name, environment: environment.name };
  const path = linkPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(file, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600);
  process.stdout.write(`Linked ${project.name}/${environment.name}.\n`);
}

async function loadLink(cwd = process.cwd()): Promise<LinkFile> {
  let value: unknown;
  try { value = JSON.parse(await readFile(linkPath(cwd), "utf8")); } catch { throw new Error("No Knotplane link found. Run knotplane link first."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Knotplane link file is invalid");
  const link = value as Partial<LinkFile>;
  if (link.version !== 1 || typeof link.controlUrl !== "string" || typeof link.projectId !== "string" || typeof link.environmentId !== "string" || typeof link.project !== "string" || typeof link.environment !== "string") throw new Error("Knotplane link file is invalid");
  return link as LinkFile;
}

async function commandEnvironment(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0];
  if (action !== "pull" && action !== "push") throw new Error("Usage: knotplane env <pull|push> [snapshot.json] --project <name-or-id> --environment <name-or-id>");
  if (action === "pull") { await commandEnvironmentPull(args); return; }
  await commandEnvironmentPush(args);
}

/** Only variable names and opaque scope metadata may leave Control. */
export function redactEnvironmentSnapshot(project: string, environment: string, variables: { project: readonly string[]; environment: readonly string[] }): EnvironmentSnapshot {
  const safeNames = (names: readonly string[]) => [...new Set(names)].sort().filter((name) => variableNamePattern.test(name));
  return Object.freeze({ format: "knotplane.environment/v1", project, environment, exportedAt: new Date().toISOString(), variables: { project: safeNames(variables.project), environment: safeNames(variables.environment) } });
}

async function commandEnvironmentPull(args: ParsedArgs): Promise<void> {
  const allowed = new Set(["project", "environment", "out", "url"]);
  for (const flag of args.flags.keys()) if (!allowed.has(flag)) throw new Error(`Unknown env pull option: --${flag}`);
  if (args.positionals.length !== 1) throw new Error("Usage: knotplane env pull --project <name-or-id> --environment <name-or-id> [--out .knotplane/environment.json]");
  const client = await clientFor(args);
  const state = await client.state();
  const projectSelector = getFlag(args, "project");
  const environmentSelector = getFlag(args, "environment");
  const linked = !projectSelector && !environmentSelector ? await loadLink() : null;
  if (Boolean(projectSelector) !== Boolean(environmentSelector)) throw new Error("Pass both --project and --environment, or use knotplane link");
  const project = linked ? selectProject(state, linked.projectId) : selectProject(state, projectSelector as string);
  const environment = linked ? selectEnvironment(state, linked.environmentId, project.id) : selectEnvironment(state, environmentSelector as string, project.id);
  const [projectVariables, environmentVariables] = await Promise.all([client.sharedVariables("projects", project.id), client.sharedVariables("environments", environment.id)]);
  const snapshot = redactEnvironmentSnapshot(project.name, environment.name, { project: projectVariables.names, environment: environmentVariables.names });
  const output = resolve(process.cwd(), getFlag(args, "out") ?? ".knotplane/environment.json");
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  await writeFile(output, JSON.stringify(snapshot, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(output, 0o600);
  process.stdout.write(`Exported variable names only to ${output}. Secret values were not read or written.\n`);
}

async function commandEnvironmentPush(args: ParsedArgs): Promise<void> {
  const allowed = new Set(["project", "environment", "set", "unset", "value-stdin", "url"]);
  for (const flag of args.flags.keys()) if (!allowed.has(flag)) throw new Error(`Unknown env push option: --${flag}`);
  const input = args.positionals[1];
  if (!input || args.positionals.length !== 2) throw new Error("Usage: knotplane env push <snapshot.json> --project <name-or-id> --environment <name-or-id> (--set NAME --value-stdin | --unset NAME)");
  const set = getFlag(args, "set"), unset = getFlag(args, "unset");
  if (Boolean(set) === Boolean(unset) || (set !== undefined && !variableNamePattern.test(set)) || (unset !== undefined && !variableNamePattern.test(unset))) throw new Error("Use exactly one valid --set NAME or --unset NAME");
  if (set !== undefined && !hasFlag(args, "value-stdin")) throw new Error("env push --set requires --value-stdin so values never enter argv or snapshots");
  if (unset !== undefined && args.flags.has("value-stdin")) throw new Error("env push --unset does not accept --value-stdin");
  const snapshot = JSON.parse(await readFile(resolve(process.cwd(), input), "utf8")) as Partial<EnvironmentSnapshot>;
  if (!validEnvironmentSnapshot(snapshot)) throw new Error("Environment snapshot is invalid or contains forbidden values");
  const client = await clientFor(args);
  const state = await client.state();
  const projectSelector = getFlag(args, "project"), environmentSelector = getFlag(args, "environment");
  const linked = !projectSelector && !environmentSelector ? await loadLink() : null;
  if (Boolean(projectSelector) !== Boolean(environmentSelector)) throw new Error("Pass both --project and --environment, or use knotplane link");
  const project = linked ? selectProject(state, linked.projectId) : selectProject(state, projectSelector as string);
  const environment = linked ? selectEnvironment(state, linked.environmentId, project.id) : selectEnvironment(state, environmentSelector as string, project.id);
  if (snapshot.project !== project.name || snapshot.environment !== environment.name) throw new Error("Snapshot target does not match the selected Project and Environment");
  const current = await client.sharedVariables("environments", environment.id);
  const value = set === undefined ? undefined : await readVariableValueFromStdin();
  const result = await client.updateSharedVariables("environments", environment.id, { version: current.version, ...(set === undefined ? {} : { set: { [set]: value as string } }), ...(unset === undefined ? {} : { unset: [unset] }) });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

function validEnvironmentSnapshot(value: Partial<EnvironmentSnapshot>): value is EnvironmentSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value as object).some((key) => !["format", "project", "environment", "exportedAt", "variables"].includes(key)) || value.format !== "knotplane.environment/v1" || typeof value.project !== "string" || typeof value.environment !== "string" || typeof value.exportedAt !== "string" || !value.variables || typeof value.variables !== "object" || Array.isArray(value.variables)) return false;
  const variables = value.variables as Record<string, unknown>;
  return Object.keys(variables).every((key) => key === "project" || key === "environment") && [variables.project, variables.environment].every((names) => Array.isArray(names) && names.every((name) => typeof name === "string" && variableNamePattern.test(name)));
}

function configurationKey(value: string): string {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[A-Z]/.test(cleaned) ? cleaned : `RESOURCE_${cleaned || "ITEM"}`;
}

/** Converts only non-secret, desired-state metadata into portable JSON IaC. */
export function exportConfiguration(state: ProjectState, project: { id: string; name: string }, environment: Environment): ExportedConfiguration {
  const resourceEntries = state.resources.filter((resource) => resource.environmentId === environment.id);
  const resourceNames = new Map(resourceEntries.map((resource) => [resource.id, configurationKey(resource.name)]));
  const serviceNames = new Map(state.services.filter((service) => service.environmentId === environment.id).map((service) => [service.id, service.name]));
  const resources = Object.fromEntries(resourceEntries.map((resource) => [resourceNames.get(resource.id) as string, { type: resource.type, name: resource.name, ...(resource.pool === undefined ? {} : { pool: resource.pool }) }]));
  const services = Object.fromEntries(state.services.filter((service) => service.environmentId === environment.id).map((service) => {
    const raw = service as typeof service & { port?: number; domains?: string[]; git?: unknown; preDeploy?: string[]; command?: string[]; links?: Record<string, string>; volumes?: unknown };
    const bindings: Record<string, string | { service: string }> = Object.fromEntries(Object.entries(raw.bindings ?? {}).map(([alias, id]) => [alias, resourceNames.get(id) ?? id]));
    for (const [alias, id] of Object.entries(raw.links ?? {})) bindings[alias] = { service: serviceNames.get(id) ?? id };
    const definition: Record<string, unknown> = { kind: raw.kind ?? "bot", ...(raw.image === undefined ? {} : { image: raw.image }), ...(raw.git === undefined ? {} : { git: raw.git }), ...(raw.port === undefined ? {} : { port: raw.port }), ...(raw.domains === undefined ? {} : { domains: raw.domains }), ...(Object.keys(bindings).length === 0 ? {} : { bindings }), ...(raw.rpc === undefined ? {} : { rpc: raw.rpc }), ...(raw.rpcBindings === undefined ? {} : { rpcBindings: raw.rpcBindings }), ...(raw.preDeploy === undefined ? {} : { preDeploy: raw.preDeploy }), ...(raw.command === undefined ? {} : { command: raw.command }), ...(raw.limits === undefined ? {} : { limits: raw.limits }), ...(raw.volumes === undefined ? {} : { volumes: raw.volumes }) };
    return [service.name, definition];
  }));
  return { name: project.name, environment: environment.name, resources, services };
}

export function computeDrift(desired: ProjectDefinition, state: ProjectState, environment: Environment): Array<{ kind: "resource" | "service"; name: string; change: "missing" | "unexpected" | "different"; fields: string[] }> {
  const changes: Array<{ kind: "resource" | "service"; name: string; change: "missing" | "unexpected" | "different"; fields: string[] }> = [];
  const actualResources = new Map(state.resources.filter((item) => item.environmentId === environment.id).map((item) => [item.name, item]));
  const desiredResources = new Map(Object.entries(desired.resources ?? {}).map(([key, value]) => [value.name ?? defaultResourceName(key), value]));
  for (const [name, resource] of desiredResources) {
    const actual = actualResources.get(name);
    if (!actual) changes.push({ kind: "resource", name, change: "missing", fields: [] });
    else if (actual.type !== resource.type) changes.push({ kind: "resource", name, change: "different", fields: ["type"] });
  }
  for (const name of actualResources.keys()) if (!desiredResources.has(name)) changes.push({ kind: "resource", name, change: "unexpected", fields: [] });
  const actualServices = new Map(state.services.filter((item) => item.environmentId === environment.id).map((item) => [item.name, item]));
  for (const [name, definition] of Object.entries(desired.services)) {
    const actual = actualServices.get(name);
    if (!actual) { changes.push({ kind: "service", name, change: "missing", fields: [] }); continue; }
    const fields: string[] = [];
    if ((actual.kind ?? "bot") !== (definition.kind ?? "bot")) fields.push("kind");
    if (actual.image !== definition.image) fields.push("image");
    if (JSON.stringify(actual.command ?? []) !== JSON.stringify(definition.command ?? [])) fields.push("command");
    if (JSON.stringify(actual.limits ?? {}) !== JSON.stringify(definition.limits ?? {})) fields.push("limits");
    if (JSON.stringify(actual.volumes ?? []) !== JSON.stringify(definition.volumes ?? [])) fields.push("volumes");
    if (fields.length) changes.push({ kind: "service", name, change: "different", fields });
  }
  for (const name of actualServices.keys()) if (!Object.hasOwn(desired.services, name)) changes.push({ kind: "service", name, change: "unexpected", fields: [] });
  return changes.sort((left, right) => `${left.kind}:${left.name}`.localeCompare(`${right.kind}:${right.name}`));
}

async function commandExport(args: ParsedArgs): Promise<void> {
  const allowed = new Set(["project", "environment", "out", "url"]);
  for (const flag of args.flags.keys()) if (!allowed.has(flag)) throw new Error(`Unknown export option: --${flag}`);
  if (args.positionals.length > 0) throw new Error("Usage: knotplane export --project <name-or-id> --environment <name-or-id> [--out knotplane.export.json]");
  const client = await clientFor(args), state = await client.state();
  const project = selectProject(state, getFlag(args, "project") ?? (await loadLink()).projectId);
  const environment = selectEnvironment(state, getFlag(args, "environment") ?? (await loadLink()).environmentId, project.id);
  const exported = exportConfiguration(state, project, environment);
  const output = resolve(process.cwd(), getFlag(args, "out") ?? "knotplane.export.json");
  await writeFile(output, JSON.stringify(exported, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(output, 0o600);
  process.stdout.write(`Exported non-secret configuration to ${output}.\n`);
}

/**
 * Imports a declarative, non-secret configuration through the normal Change
 * planner. It never reads shared-variable values and rejects service variable
 * fields, so an export/import round trip cannot overwrite a target secret.
 */
async function commandImport(args: ParsedArgs): Promise<void> {
  const allowed = new Set(["trust-ts", "apply", "url"]);
  for (const flag of args.flags.keys()) if (!allowed.has(flag)) throw new Error(`Unknown import option: --${flag}`);
  if (args.positionals.length !== 1) throw new Error("Usage: knotplane import <config.json|config.ts --trust-ts> [--apply] [--url URL]");
  const config = await loadProject(args);
  assertImportHasNoVariableValues(config);
  const client = await clientFor(args), state = await client.state();
  const project = selectProject(state, config.name);
  const environment = selectEnvironment(state, config.environment ?? "production", project.id);
  const change = await client.planChange(configChange(config, environment.id));
  process.stdout.write(JSON.stringify(change, null, 2) + "\n");
  if (!hasFlag(args, "apply")) {
    process.stdout.write(`No changes applied. Re-run with --apply after reviewing ${change.id}.\n`);
    return;
  }
  if (isProtected(environment)) {
    process.stdout.write(`Protected environment import is staged as ${change.id}. Approve it with knotplane changes approve ${change.id}, then apply it.\n`);
    return;
  }
  await client.actOnChange(change.id, "apply", change.specHash);
  await waitForAppliedChange(client, change.id);
  process.stdout.write(`Applied ${change.id}.\n`);
}

export function assertImportHasNoVariableValues(config: ProjectDefinition): void {
  for (const [name, service] of Object.entries(config.services)) {
    if (Object.keys(service.variables ?? {}).length > 0) throw new Error(`Import refuses service variable values for ${name}. Use knotplane variables set NAME --value-stdin after review.`);
  }
}

async function commandDrift(args: ParsedArgs): Promise<void> {
  const config = await loadProject(args);
  const client = await clientFor(args), state = await client.state();
  const project = selectProject(state, config.name);
  const environment = selectEnvironment(state, config.environment ?? "production", project.id);
  const drift = computeDrift(config, state, environment);
  process.stdout.write(JSON.stringify({ project: project.name, environment: environment.name, drift }, null, 2) + "\n");
  if (drift.length) process.exitCode = 2;
}

async function commandLogin(args: ParsedArgs): Promise<void> {
  const password = hasFlag(args, "password-stdin") ? await readPasswordFromStdin() : process.env.KNOTPLANE_PASSWORD;
  if (!password) throw new Error("Set KNOTPLANE_PASSWORD or pass --password-stdin for non-interactive login");
  const client = await clientFor(args);
  await client.login(password);
  process.stdout.write("Logged in. Session is stored with owner-only file permissions.\n");
}

async function readPasswordFromStdin(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let value = "";
  for await (const chunk of process.stdin) value += chunk;
  return value.trimEnd();
}

/** Shared-variable values must not enter argv, shell history, or config files.
 * A terminal newline is framing only. Other characters are preserved. */
async function readVariableValueFromStdin(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let value = "";
  for await (const chunk of process.stdin) value += chunk;
  return value.endsWith("\r\n") ? value.slice(0, -2) : value.endsWith("\n") ? value.slice(0, -1) : value;
}

async function commandLogout(args: ParsedArgs): Promise<void> {
  const client = await clientFor(args);
  await client.logout();
  process.stdout.write("Logged out.\n");
}

/** Team passwords flow only through standard input; invitations print their
 * one-time token once so callers can deliver it through a secure channel. */
async function commandTeam(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0];
  const client = await clientFor(args);
  if (action === "list") {
    if (args.positionals.length !== 1) throw new Error("Usage: knotplane team list [--url URL]");
    process.stdout.write(JSON.stringify(await client.team(), null, 2) + "\n");
    return;
  }
  if (action === "login") {
    const email = getFlag(args, "email");
    if (args.positionals.length !== 1 || !email || !hasFlag(args, "password-stdin")) throw new Error("Usage: knotplane team login --email user@example.com --password-stdin [--url URL]");
    await client.loginTeam(email, await readPasswordFromStdin());
    process.stdout.write("Logged in with scoped team access.\n");
    return;
  }
  if (action === "redeem") {
    if (args.positionals.length !== 1 || !hasFlag(args, "token-stdin") || args.flags.has("password-stdin") || getFlag(args, "display-name") !== undefined) throw new Error("Usage: knotplane team redeem --token-stdin [--url URL] (stdin JSON: token, password, optional displayName)");
    const redemption = await readTeamRedemptionFromStdin();
    await client.redeemTeamInvitation(redemption.token, redemption.password, redemption.displayName);
    process.stdout.write("Invitation redeemed. Scoped session stored with owner-only file permissions.\n");
    return;
  }
  if (action === "invite") {
    const email = getFlag(args, "email"), role = getFlag(args, "role");
    const expires = getFlag(args, "expires-at");
    const expiresAt = expires === undefined ? undefined : Number(expires);
    if (args.positionals.length !== 1 || !email || (role !== "admin" && role !== "developer" && role !== "viewer") || (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()))) throw new Error("Usage: knotplane team invite --email user@example.com --role admin|developer|viewer [--project-id id] [--environment-id id] [--expires-at epoch-ms] [--url URL]");
    const result = await client.inviteTeamMember({ email, role, ...(getFlag(args, "project-id") === undefined ? {} : { projectId: getFlag(args, "project-id") }), ...(getFlag(args, "environment-id") === undefined ? {} : { environmentId: getFlag(args, "environment-id") }), ...(expiresAt === undefined ? {} : { expiresAt }) });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (action === "revoke" || action === "remove") {
    const id = args.positionals[1];
    if (!id || args.positionals.length !== 2) throw new Error(`Usage: knotplane team ${action} <id> [--url URL]`);
    if (action === "revoke") await client.deleteTeamInvitation(id);
    else {
      const projectId = getRequiredFlag(args, "project-id"), environmentId = getFlag(args, "environment-id");
      await client.deleteTeamMember(id, { projectId, ...(environmentId === undefined ? {} : { environmentId }) });
    }
    process.stdout.write(`${action === "revoke" ? "Invitation revoked" : "Member removed"}.\n`);
    return;
  }
  throw new Error("Usage: knotplane team <list|login|redeem|invite|revoke|remove> ...");
}

export async function readTeamRedemptionFromStdin(): Promise<{ token: string; password: string; displayName?: string }> {
  const raw = await readPasswordFromStdin();
  return parseTeamRedemptionInput(raw);
}

/** Parses the single stdin document used by `team redeem`; tokens/passwords
 * never appear in arguments, diagnostics, generated files, or stdout. */
export function parseTeamRedemptionInput(raw: string): { token: string; password: string; displayName?: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("Invitation redemption input must be a JSON object"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invitation redemption input must be a JSON object");
  const value = parsed as Record<string, unknown>;
  if (Object.keys(value).some((key) => key !== "token" && key !== "password" && key !== "displayName") || typeof value.token !== "string" || !value.token || value.token.length > 1024 || typeof value.password !== "string" || value.password.length < 12 || value.password.length > 1024 || (value.displayName !== undefined && (typeof value.displayName !== "string" || value.displayName.length > 120))) throw new Error("Invitation redemption input is invalid");
  return { token: value.token, password: value.password, ...(value.displayName === undefined ? {} : { displayName: value.displayName }) };
}

async function commandObservability(args: ParsedArgs): Promise<void> {
  const client = await clientFor(args);
  if (args.command === "metrics") {
    if (args.positionals.length) throw new Error("Usage: knotplane metrics [--url URL]");
    process.stdout.write(await client.metrics());
    return;
  }
  if (args.command === "audit") {
    if (args.positionals.length) throw new Error("Usage: knotplane audit [--url URL]");
    const limit = getFlag(args, "limit");
    const parsed = limit === undefined ? undefined : Number(limit);
    if (parsed !== undefined && (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1_000)) throw new Error("--limit must be an integer from 1 to 1000");
    process.stdout.write(JSON.stringify(await client.audit(parsed), null, 2) + "\n");
    return;
  }
  if (args.positionals[0] !== "export" || args.positionals.length !== 1 || getFlag(args, "data") !== undefined || getFlag(args, "file") !== undefined || hasFlag(args, "stdin")) throw new Error("Usage: knotplane otlp export [--url URL]");
  process.stdout.write(JSON.stringify(await client.exportOtlpMetrics(), null, 2) + "\n");
}

async function commandState(args: ParsedArgs): Promise<void> {
  const client = await clientFor(args);
  process.stdout.write(JSON.stringify(await client.state(), null, 2) + "\n");
}

async function commandDeploy(args: ParsedArgs): Promise<void> {
  const config = await loadProject(args);
  preflightEnvironmentReferences(config);
  const client = await clientFor(args);
  const state = await client.state();
  const project = await ensureProject(client, state, config.name);
  const current = await client.state();
  const environment = await ensureEnvironment(client, current, project.id, config.environment ?? "production");
  if (isProtected(environment)) {
    const change = await client.planChange(configChange(config, environment.id));
    process.stdout.write(`Staged ${change.id}. Review it with knotplane changes show ${change.id}, then approve and apply.\n`);
    return;
  }
  if (hasServiceBindingCycle(config) || hasRPCDeploymentConfiguration(config)) {
    const change = await client.planChange(configChange(config, environment.id));
    await client.actOnChange(change.id, "apply", change.specHash);
    await waitForAppliedChange(client, change.id);
    process.stdout.write(`Applied ${change.id}. Service bindings and RPC declarations were deployed together.\n`);
    return;
  }
  let refreshed = await client.state();
  const resourceIds = new Map<string, string>();
  for (const [name, resource] of Object.entries(config.resources ?? {})) {
    const platformName = resource.name ?? defaultResourceName(name);
    let existing = refreshed.resources.find((item) => item.environmentId === environment.id && item.name === platformName);
    if (!existing) {
      const created = await client.createResource(environment.id, platformName, resource.type);
      await client.waitForOperation(created.operationId);
      refreshed = await client.state();
      existing = refreshed.resources.find((item) => item.id === created.resourceId);
    }
    if (!existing) throw new Error(`Resource ${name} was not visible after creation`);
    if (existing.type !== resource.type) throw new Error(`Resource ${name} has type ${existing.type}, expected ${resource.type}`);
    resourceIds.set(name, existing.id);
  }
  for (const [name, definition] of orderedServiceEntries(config)) {
    const spec = serviceDeployment(definition, resourceIds);
    const existing = refreshed.services.find((item) => item.environmentId === environment.id && item.name === name);
    const result = existing ? await client.updateService(existing.id, spec) : await client.deployService(environment.id, name, spec);
    await client.waitForOperation(result.operationId);
    process.stdout.write(`Deployed ${name}\n`);
    refreshed = await client.state();
  }
}

async function waitForAppliedChange(client: ControlClient, id: string, timeoutMs = 10 * 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const change = await client.change(id);
    if (change.status === "applied") return;
    if (change.status === "partially_failed" || change.status === "discarded" || change.status === "rejected") {
      const errors = change.items.flatMap((item) => item.error ? [item.error] : []);
      throw new KnotplaneApiError(409, `Change ${id} ${change.status}${errors.length > 0 ? `: ${errors.join("; ")}` : ""}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
  }
  throw new KnotplaneApiError(408, `Timed out waiting for Change ${id}`);
}

async function commandPlan(args: ParsedArgs): Promise<void> {
  const config = await loadProject(args);
  preflightEnvironmentReferences(config);
  const client = await clientFor(args);
  const state = await client.state();
  const project = await ensureProject(client, state, config.name);
  const environment = await ensureEnvironment(client, await client.state(), project.id, config.environment ?? "production");
  process.stdout.write(JSON.stringify(await client.planChange(configChange(config, environment.id)), null, 2) + "\n");
}

async function commandLogs(args: ParsedArgs): Promise<void> {
  const name = args.positionals[0];
  if (!name) throw new Error("Usage: knotplane logs <service-name>");
  const client = await clientFor(args);
  const state = await client.state();
  const service = resolveService(state, name, getFlag(args, "environment"), getFlag(args, "project"));
  process.stdout.write(await client.logs(service.id, Number(getFlag(args, "tail") ?? 100)));
}

async function commandRollback(args: ParsedArgs): Promise<void> {
  const name = args.positionals[0];
  if (!name) throw new Error("Usage: knotplane rollback <service-name>");
  const client = await clientFor(args);
  const state = await client.state();
  const service = resolveService(state, name, getFlag(args, "environment"), getFlag(args, "project"));
  const environment = state.environments.find((item) => item.id === service.environmentId);
  if (environment && isProtected(environment)) {
    const change = await client.planChange({ environmentId: environment.id, actions: [{ serviceId: service.id, action: "rollback" }] });
    process.stdout.write(`Staged rollback ${change.id}.\n`);
    return;
  }
  const result = await client.rollback(service.id);
  await client.waitForOperation(result.operationId);
  process.stdout.write(`Rolled back ${name}\n`);
}

async function commandRestart(args: ParsedArgs): Promise<void> {
  const name = args.positionals[0];
  if (!name) throw new Error("Usage: knotplane restart <service-name>");
  const client = await clientFor(args);
  const state = await client.state();
  const service = resolveService(state, name, getFlag(args, "environment"), getFlag(args, "project"));
  const environment = state.environments.find((item) => item.id === service.environmentId);
  if (!environment) throw new Error(`Service ${name} has no environment`);
  const change = await client.planChange({ environmentId: environment.id, actions: [{ serviceId: service.id, action: "restart" }] });
  if (isProtected(environment)) {
    process.stdout.write(`Staged restart ${change.id}. Review it with knotplane changes show ${change.id}, then approve and apply.\n`);
    return;
  }
  await client.actOnChange(change.id, "apply", change.specHash);
  await waitForAppliedChange(client, change.id);
  process.stdout.write(`Restarted ${name}\n`);
}

function commandArgv(raw: string | undefined, label: string): string[] {
  if (!raw) throw new Error(`${label} requires --command-json '["program","arg"]'`);
  let command: unknown;
  try { command = JSON.parse(raw); } catch { throw new Error(`${label} --command-json must be a JSON argv array`); }
  if (!Array.isArray(command) || command.length < 1 || command.length > 64 || command.some((value) => typeof value !== "string" || !value || value.length > 1_024 || value.includes("\0") || value.includes("\n") || value.includes("\r"))) throw new Error(`${label} --command-json must be a safe argv array`);
  return command as string[];
}

/** Owner-only bounded service console. It deliberately accepts argv JSON, never a shell string. */
async function commandServiceConsole(args: ParsedArgs): Promise<void> {
  const name = args.positionals[0];
  if (!name || args.positionals.length !== 1) throw new Error("Usage: knotplane console <service> --command-json '[\"program\",\"arg\"]' [--project name] [--environment name] [--url URL]");
  const client = await clientFor(args);
  const service = resolveService(await client.state(), name, getFlag(args, "environment"), getFlag(args, "project"));
  const result = await client.serviceConsole(service.id, commandArgv(getFlag(args, "command-json"), "knotplane console"));
  process.stdout.write(result.output);
  if (!result.output.endsWith("\n")) process.stdout.write("\n");
  if (result.truncated) process.stderr.write("knotplane: console output was truncated by the service limit\n");
  if (result.exitCode !== 0) process.exitCode = result.exitCode;
}

/** Opens the explicitly granted local tunnel. The token is sent directly to
 * loopback and never printed, persisted, or placed in an environment variable. */
async function commandServiceTunnel(args: ParsedArgs): Promise<void> {
  const name = args.positionals[0];
  if (!name || args.positionals.length !== 1) throw new Error("Usage: knotplane tunnel <service> [--port service-port] [--ttl-ms milliseconds] [--project name] [--environment name] [--url URL]");
  const port = getFlag(args, "port"), ttlMs = getFlag(args, "ttl-ms");
  const requestedPort = port === undefined ? undefined : Number(port), requestedTtl = ttlMs === undefined ? undefined : Number(ttlMs);
  if ((requestedPort !== undefined && (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65_535)) || (requestedTtl !== undefined && (!Number.isInteger(requestedTtl) || requestedTtl < 1_000 || requestedTtl > 3_600_000))) throw new Error("Tunnel port or ttl is invalid");
  const client = await clientFor(args);
  const service = resolveService(await client.state(), name, getFlag(args, "environment"), getFlag(args, "project"));
  if ((service.kind ?? "bot") !== "web" && (service.kind ?? "bot") !== "bot") throw new Error("Only web and bot services can open a tunnel");
  if (service.state !== "running") throw new Error("Only running services can open a tunnel");
  const grant = await client.createServiceTunnel(service.id, { ...(requestedPort === undefined ? {} : { port: requestedPort }), ...(requestedTtl === undefined ? {} : { ttlMs: requestedTtl }) });
  if (grant.host !== "127.0.0.1" || grant.protocol !== "knotplane-tunnel/1" || !Number.isInteger(grant.port) || grant.port < 1 || grant.port > 65_535) throw new Error("Control Plane returned an unsafe tunnel grant");
  process.stderr.write(`Opening local tunnel to ${service.name}:${grant.servicePort}. Press Ctrl+C to close.\n`);
  const socket = createConnection({ host: grant.host, port: grant.port });
  await new Promise<void>((resolve_, reject) => { socket.once("connect", resolve_); socket.once("error", reject); });
  socket.write(`Knotplane-Tunnel/1 ${grant.token}\n`);
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  await new Promise<void>((resolve_, reject) => { socket.once("close", resolve_); socket.once("error", reject); });
}

async function commandBackup(args: ParsedArgs): Promise<void> {
  const name = args.positionals[0];
  if (!name) throw new Error("Usage: knotplane backup <postgresql-resource> [--project name-or-id] [--environment name-or-id] [--json]");
  const client = await clientFor(args);
  const resource = resolvePostgreSQLResource(await client.state(), name, getFlag(args, "environment"), getFlag(args, "project"));
  const completed = await client.waitForBackup((await client.createBackup(resource.id)).id);
  if (hasFlag(args, "json")) {
    process.stdout.write(JSON.stringify(completed, null, 2) + "\n");
    return;
  }
  process.stdout.write(`Created backup ${completed.id} for ${resource.name}${completed.bytes === undefined || completed.bytes === null ? "" : ` (${formatBytes(completed.bytes)})`}\n`);
}

async function commandBackups(args: ParsedArgs): Promise<void> {
  const client = await clientFor(args);
  const state = await client.state();
  const environmentIds = selectedEnvironmentIds(state, getFlag(args, "environment"), getFlag(args, "project"));
  const jobs = filterBackups(state.backups ?? [], environmentIds);
  if (hasFlag(args, "json")) {
    process.stdout.write(JSON.stringify(jobs, null, 2) + "\n");
    return;
  }
  if (jobs.length === 0) {
    process.stdout.write("No backup jobs found.\n");
    return;
  }
  for (const job of jobs) {
    const size = job.bytes === undefined || job.bytes === null ? "-" : formatBytes(job.bytes);
    const target = job.kind === "restore" && job.targetEnvironmentName ? ` → ${job.targetEnvironmentName}` : "";
    process.stdout.write(`${job.id}  ${job.kind}  ${job.status}  ${job.resourceName}${target}  ${size}\n`);
  }
}

type ServiceVolumeBackupJob = {
  id: string;
  kind: string;
  status: string;
  projectId: string;
  environmentId: string;
  serviceId: string;
  volumeName: string;
  backupId: string | null;
  targetServiceId: string | null;
  targetVolumeName: string | null;
  bytes: number | null;
  checksum: string | null;
  error: string | null;
  createdAt: number;
  completedAt: number | null;
};

type ServiceVolumeBackupPolicy = {
  id: string;
  serviceId: string;
  volumeName: string;
  environmentId: string;
  intervalMinutes: number;
  retainCount: number;
  nextAttemptAt: number | null;
  lastSkipReason: string | null;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
};

const volumeBackupFlags = new Set([
  "url",
  "json",
  "project",
  "environment",
  "volume",
  "interval-minutes",
  "retain",
  "target-service",
  "target-environment",
  "confirm",
]);

function serviceVolumeBackupUsage(): never {
  throw new Error("Usage: knotplane volume-backups <list|create|restore|verify|delete|policy> ... [--url URL]");
}

function assertVolumeBackupFlags(args: ParsedArgs): void {
  for (const flag of args.flags.keys()) {
    if (!volumeBackupFlags.has(flag)) throw new Error(`Unknown volume-backups option: --${flag}`);
  }
}

function numericVolumeBackupFlag(args: ParsedArgs, name: string, minimum: number, maximum: number): number {
  const value = getFlag(args, name);
  const number = Number(value);
  if (!value || !Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new Error(`--${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return number;
}

function volumeNames(service: ProjectState["services"][number]): string[] {
  return service.volumes
    .map((volume) => volume.name)
    .filter((name): name is string => typeof name === "string" && name.length > 0);
}

function writableVolumeNames(service: ProjectState["services"][number]): string[] {
  return service.volumes
    .filter((volume) => volume.readOnly !== true)
    .map((volume) => volume.name)
    .filter((name): name is string => typeof name === "string" && name.length > 0);
}

function requireStoppedSourceServiceVolume(
  state: ProjectState,
  service: ProjectState["services"][number],
  volumeName: string,
): void {
  const environment = state.environments.find((item) => item.id === service.environmentId);
  if (!environment) throw new Error("Service environment was not returned by Control Plane");
  if (service.desired !== "stopped" || service.state !== "stopped") {
    throw new Error("Source service must be fully stopped before this operation");
  }
  if (!volumeNames(service).includes(volumeName)) throw new Error(`Service does not declare volume: ${volumeName}`);
}

function requireRestoreTargetServiceVolume(
  state: ProjectState,
  service: ProjectState["services"][number],
  volumeName: string,
  source: { environmentId: string; projectId: string },
): void {
  const environment = state.environments.find((item) => item.id === service.environmentId);
  if (!environment) throw new Error("Service environment was not returned by Control Plane");
  if (environment.projectId !== source.projectId) throw new Error("Restore target must belong to the backup project");
  if (source.environmentId === environment.id) {
    throw new Error("Restore target must be in a different environment");
  }
  if (environment.protected || environment.closedAt || (environment.expiresAt !== undefined && environment.expiresAt !== null && environment.expiresAt <= Date.now())) {
    throw new Error("Restore target must be in an active non-protected environment");
  }
  if (service.desired !== "stopped" || service.state !== "stopped") {
    throw new Error("Restore target service must be fully stopped before this operation");
  }
  if (!writableVolumeNames(service).includes(volumeName)) throw new Error(`Restore target must declare a writable volume: ${volumeName}`);
}

function requireDeclaredServiceVolume(
  service: ProjectState["services"][number],
  volumeName: string,
): void {
  if (!volumeNames(service).includes(volumeName)) throw new Error(`Service does not declare volume: ${volumeName}`);
}

function volumeBackupRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Control Plane returned an invalid Service Volume backup response");
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Control Plane returned an invalid Service Volume backup ${field}`);
  return value;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function serviceVolumeBackupJob(value: unknown): ServiceVolumeBackupJob {
  const item = volumeBackupRecord(value);
  return {
    id: requiredString(item.id, "id"),
    kind: requiredString(item.kind, "kind"),
    status: requiredString(item.status, "status"),
    projectId: requiredString(item.projectId, "projectId"),
    environmentId: requiredString(item.environmentId, "environmentId"),
    serviceId: requiredString(item.serviceId, "serviceId"),
    volumeName: requiredString(item.volumeName, "volumeName"),
    backupId: nullableString(item.backupId),
    targetServiceId: nullableString(item.targetServiceId),
    targetVolumeName: nullableString(item.targetVolumeName),
    bytes: nullableNumber(item.bytes),
    checksum: nullableString(item.checksum),
    error: nullableString(item.error),
    createdAt: nullableNumber(item.createdAt) ?? 0,
    completedAt: nullableNumber(item.completedAt),
  };
}

function serviceVolumeBackupPolicy(value: unknown): ServiceVolumeBackupPolicy {
  const item = volumeBackupRecord(value);
  return {
    id: requiredString(item.id, "id"),
    serviceId: requiredString(item.serviceId, "serviceId"),
    volumeName: requiredString(item.volumeName, "volumeName"),
    environmentId: requiredString(item.environmentId, "environmentId"),
    intervalMinutes: nullableNumber(item.intervalMinutes) ?? 0,
    retainCount: nullableNumber(item.retainCount) ?? 0,
    nextAttemptAt: nullableNumber(item.nextAttemptAt),
    lastSkipReason: nullableString(item.lastSkipReason),
    lastRunAt: nullableNumber(item.lastRunAt),
    createdAt: nullableNumber(item.createdAt) ?? 0,
    updatedAt: nullableNumber(item.updatedAt) ?? 0,
  };
}

async function serviceVolumeBackupRequest<T>(
  args: ParsedArgs,
  path: string,
  options: { method?: "GET" | "POST" | "DELETE"; body?: unknown } = {},
): Promise<T> {
  const url = controlUrl(args);
  const session = await readSession(url);
  const response = await fetch(new URL(path.replace(/^\/+/, ""), `${url.replace(/\/+$/, "")}/`), {
    method: options.method ?? "GET",
    headers: {
      accept: "application/json",
      ...(options.body === undefined ? {} : { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }),
      ...(session ? { cookie: session } : {}),
      ...(options.method === "POST" || options.method === "DELETE" ? { origin: new URL(url).origin } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null) as { error?: unknown } | T | null;
  if (!response.ok) {
    const message = result && typeof result === "object" && "error" in result && typeof result.error === "string"
      ? result.error
      : `Request failed (${response.status})`;
    throw new KnotplaneApiError(response.status, message);
  }
  return result as T;
}

function printServiceVolumeBackup(value: ServiceVolumeBackupJob | ServiceVolumeBackupPolicy | { items: ServiceVolumeBackupJob[]; policies: ServiceVolumeBackupPolicy[] }, json: boolean): void {
  if (json) {
    process.stdout.write(JSON.stringify(value, null, 2) + "\n");
    return;
  }
  if ("items" in value) {
    if (!value.items.length && !value.policies.length) {
      process.stdout.write("No Service Volume backups or policies found.\n");
      return;
    }
    for (const job of value.items) process.stdout.write(`${job.id}  ${job.kind}  ${job.status}  ${job.volumeName}${job.bytes === null ? "" : `  ${formatBytes(job.bytes)}`}\n`);
    for (const policy of value.policies) process.stdout.write(`policy ${policy.id}  ${policy.volumeName}  every ${policy.intervalMinutes}m  retain ${policy.retainCount}${policy.lastSkipReason ? `  skipped: ${policy.lastSkipReason}` : ""}\n`);
    return;
  }
  if ("intervalMinutes" in value) {
    process.stdout.write(`Saved policy ${value.id} for ${value.volumeName}: every ${value.intervalMinutes}m, retain ${value.retainCount}\n`);
    return;
  }
  process.stdout.write(`${value.kind === "restore" ? "Queued restore" : "Queued backup"} ${value.id} for ${value.volumeName}\n`);
}

function serviceVolumeVerification(value: unknown): { verified: true; bytes: number; checksum: string } {
  const item = volumeBackupRecord(value);
  if (item.verified !== true || typeof item.bytes !== "number" || !Number.isSafeInteger(item.bytes) || item.bytes < 0 || typeof item.checksum !== "string" || !item.checksum) {
    throw new Error("Control Plane returned an invalid Service Volume verification response");
  }
  return { verified: true, bytes: item.bytes, checksum: item.checksum };
}

async function commandServiceVolumeBackups(args: ParsedArgs): Promise<void> {
  assertVolumeBackupFlags(args);
  const [action = "list", ...positionals] = args.positionals;
  const json = hasFlag(args, "json");
  if (action === "list") {
    const [name] = positionals;
    if (!name || positionals.length !== 1) serviceVolumeBackupUsage();
    const client = await clientFor(args);
    const service = resolveService(await client.state(), name, getFlag(args, "environment"), getFlag(args, "project"));
    const response = volumeBackupRecord(await serviceVolumeBackupRequest<unknown>(args, `/service-volume-backups?serviceId=${encodeURIComponent(service.id)}`));
    const items = Array.isArray(response.items) ? response.items.map(serviceVolumeBackupJob) : [];
    const policies = Array.isArray(response.policies) ? response.policies.map(serviceVolumeBackupPolicy) : [];
    printServiceVolumeBackup({ items, policies }, json);
    return;
  }
  if (action === "create") {
    const [name] = positionals;
    const volumeName = getFlag(args, "volume");
    if (!name || positionals.length !== 1 || !volumeName) serviceVolumeBackupUsage();
    const client = await clientFor(args);
    const state = await client.state();
    const service = resolveService(state, name, getFlag(args, "environment"), getFlag(args, "project"));
    requireStoppedSourceServiceVolume(state, service, volumeName);
    printServiceVolumeBackup(serviceVolumeBackupJob(await serviceVolumeBackupRequest<unknown>(args, "/service-volume-backups", { method: "POST", body: { serviceId: service.id, volumeName } })), json);
    return;
  }
  if (action === "restore") {
    const [backupId] = positionals;
    const targetName = getFlag(args, "target-service");
    const targetEnvironment = getFlag(args, "target-environment");
    const targetVolumeName = getFlag(args, "volume");
    if (!backupId || positionals.length !== 1 || !targetName || !targetEnvironment || !targetVolumeName) serviceVolumeBackupUsage();
    const backup = serviceVolumeBackupJob(await serviceVolumeBackupRequest<unknown>(args, `/service-volume-backups/${encodeURIComponent(backupId)}`));
    if (backup.kind !== "backup" || backup.status !== "succeeded") throw new Error("Only a completed Service Volume backup can be restored");
    const client = await clientFor(args);
    const state = await client.state();
    const target = resolveService(state, targetName, targetEnvironment, getFlag(args, "project"));
    requireRestoreTargetServiceVolume(state, target, targetVolumeName, {
      environmentId: backup.environmentId,
      projectId: backup.projectId,
    });
    printServiceVolumeBackup(serviceVolumeBackupJob(await serviceVolumeBackupRequest<unknown>(args, `/service-volume-backups/${encodeURIComponent(backup.id)}/restore`, { method: "POST", body: { targetServiceId: target.id, targetVolumeName } })), json);
    return;
  }
  if (action === "delete") {
    const [backupId] = positionals;
    if (!backupId || positionals.length !== 1 || !hasFlag(args, "confirm")) {
      throw new Error("Usage: knotplane volume-backups delete <backup-id> --confirm [--url URL]");
    }
    const backup = serviceVolumeBackupJob(await serviceVolumeBackupRequest<unknown>(args, `/service-volume-backups/${encodeURIComponent(backupId)}`));
    if (backup.kind !== "backup" || backup.status !== "succeeded") {
      throw new Error("Only a completed Service Volume backup can be deleted");
    }
    await serviceVolumeBackupRequest<void>(args, `/service-volume-backups/${encodeURIComponent(backup.id)}`, { method: "DELETE" });
    if (!json) process.stdout.write(`Deleted Service Volume backup ${backup.id}\n`);
    return;
  }
  if (action === "verify") {
    const [backupId] = positionals;
    if (!backupId || positionals.length !== 1) serviceVolumeBackupUsage();
    const backup = serviceVolumeBackupJob(await serviceVolumeBackupRequest<unknown>(args, `/service-volume-backups/${encodeURIComponent(backupId)}`));
    if (backup.kind !== "backup" || backup.status !== "succeeded") {
      throw new Error("Only a completed Service Volume backup can be verified");
    }
    const verification = serviceVolumeVerification(await serviceVolumeBackupRequest<unknown>(args, `/service-volume-backups/${encodeURIComponent(backup.id)}/verify`, { method: "POST", body: {} }));
    if (json) process.stdout.write(JSON.stringify(verification, null, 2) + "\n");
    else process.stdout.write(`Verified Service Volume backup ${backup.id} (${formatBytes(verification.bytes)}; checksum ${verification.checksum})\n`);
    return;
  }
  if (action === "policy") {
    const [policyAction = "list", value] = positionals;
    if (policyAction === "list") {
      if (!value || positionals.length !== 2) serviceVolumeBackupUsage();
      const client = await clientFor(args);
      const service = resolveService(await client.state(), value, getFlag(args, "environment"), getFlag(args, "project"));
      const response = volumeBackupRecord(await serviceVolumeBackupRequest<unknown>(args, `/service-volume-backups?serviceId=${encodeURIComponent(service.id)}`));
      const policies = Array.isArray(response.policies) ? response.policies.map(serviceVolumeBackupPolicy) : [];
      printServiceVolumeBackup({ items: [], policies }, json);
      return;
    }
    if (policyAction === "set") {
      const volumeName = getFlag(args, "volume");
      if (!value || positionals.length !== 2 || !volumeName) serviceVolumeBackupUsage();
      const client = await clientFor(args);
      const state = await client.state();
      const service = resolveService(state, value, getFlag(args, "environment"), getFlag(args, "project"));
      requireDeclaredServiceVolume(service, volumeName);
      const intervalMinutes = numericVolumeBackupFlag(args, "interval-minutes", 5, 525_600);
      const retainCount = numericVolumeBackupFlag(args, "retain", 1, 1_000);
      printServiceVolumeBackup(serviceVolumeBackupPolicy(await serviceVolumeBackupRequest<unknown>(args, "/service-volume-backups/policies", { method: "POST", body: { serviceId: service.id, volumeName, intervalMinutes, retainCount } })), json);
      return;
    }
    if (policyAction === "remove") {
      if (!value || positionals.length !== 2) serviceVolumeBackupUsage();
      await serviceVolumeBackupRequest<void>(args, `/service-volume-backups/policies/${encodeURIComponent(value)}`, { method: "DELETE" });
      if (!json) process.stdout.write(`Removed Service Volume backup policy ${value}\n`);
      return;
    }
    serviceVolumeBackupUsage();
  }
  serviceVolumeBackupUsage();
}

async function commandRestore(args: ParsedArgs): Promise<void> {
  const id = args.positionals[0];
  const environmentName = getFlag(args, "environment");
  if (!id || !environmentName) throw new Error("Usage: knotplane restore <backup-id> --environment <new-environment-name> [--json]");
  if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/.test(environmentName) || /^(production|prod)$/i.test(environmentName)) {
    throw new Error("--environment must name a new non-production environment");
  }
  const client = await clientFor(args);
  const backup = await client.backup(id);
  if (backup.kind !== "backup" || backup.status !== "succeeded") throw new Error("Only a completed PostgreSQL backup can be restored");
  const state = await client.state();
  if (state.environments.some((environment) => environment.projectId === backup.projectId && environment.name === environmentName && !environment.closedAt)) {
    throw new Error(`Environment already exists: ${environmentName}`);
  }
  const completed = await client.waitForBackup((await client.restoreBackup(backup.id, environmentName)).id);
  if (hasFlag(args, "json")) {
    process.stdout.write(JSON.stringify(completed, null, 2) + "\n");
    return;
  }
  process.stdout.write(`Restored ${backup.resourceName} into new environment ${environmentName}\n`);
}

async function commandChanges(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0] ?? "list";
  const client = await clientFor(args);
  if (action === "list") {
    process.stdout.write(JSON.stringify((await client.state()).changes ?? [], null, 2) + "\n");
    return;
  }
  const id = args.positionals[1];
  if (!id) throw new Error(`Usage: knotplane changes ${action} <change-id>`);
  if (action === "show") { process.stdout.write(JSON.stringify(await client.change(id), null, 2) + "\n"); return; }
  if (!(["approve", "reject", "apply", "retry", "discard"] as string[]).includes(action)) throw new Error(`Unknown change action: ${action}`);
  const change = await client.change(id);
  process.stdout.write(JSON.stringify(await client.actOnChange(id, action as "approve" | "reject" | "apply" | "retry" | "discard", change.specHash), null, 2) + "\n");
}

async function commandSync(args: ParsedArgs): Promise<void> {
  const allowedFlags = new Set(["from", "to", "services", "resources", "project", "url"]);
  for (const flag of args.flags.keys()) if (!allowedFlags.has(flag)) throw new Error(`Unknown sync option: --${flag}`);
  if (args.positionals.length) throw new Error("Usage: knotplane sync --from <environment> --to <environment> [--services api,web] [--resources db]");
  const sourceSelector = getFlag(args, "from");
  const targetSelector = getFlag(args, "to");
  if (!sourceSelector || !targetSelector) throw new Error("Usage: knotplane sync --from <environment> --to <environment> [--services api,web] [--resources db]");
  const client = await clientFor(args);
  const state = await client.state();
  const projectSelector = getFlag(args, "project");
  const source = selectEnvironment(state, sourceSelector, projectSelector);
  const target = selectEnvironment(state, targetSelector, projectSelector);
  if (source.projectId !== target.projectId) throw new Error("Source and target environments must belong to the same project");
  const serviceFlag = getFlag(args, "services");
  const resourceFlag = getFlag(args, "resources");
  if (serviceFlag !== undefined || resourceFlag !== undefined) {
    const services = syncNames(serviceFlag, "--services");
    const resources = syncNames(resourceFlag, "--resources");
    if (services.length + resources.length === 0) throw new Error("Select at least one service or resource");
    const sourceServices = new Set(state.services.filter((service) => service.environmentId === source.id).map((service) => service.name));
    const sourceResources = new Set(state.resources.filter((resource) => resource.environmentId === source.id).map((resource) => resource.name));
    for (const name of services) if (!sourceServices.has(name)) throw new Error(`Source environment does not contain service: ${name}`);
    for (const name of resources) if (!sourceResources.has(name)) throw new Error(`Source environment does not contain resource: ${name}`);
    process.stdout.write(JSON.stringify(await client.planSelectedEnvironmentSync({ environmentId: target.id, sourceEnvironmentId: source.id, selection: { services, resources } }), null, 2) + "\n");
    return;
  }
  process.stdout.write(JSON.stringify(await client.planChange({ environmentId: target.id, sourceEnvironmentId: source.id }), null, 2) + "\n");
}

const variableNamePattern = /^[A-Z][A-Z0-9_]{0,62}$/;

async function commandVariables(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0] ?? "list";
  if (!(["list", "set", "unset"] as string[]).includes(action))
    throw new Error("Usage: knotplane variables <list|set|unset> [NAME] --project <name-or-id> | --environment <name-or-id>");
  const allowed = new Set(["project", "environment", "value-stdin", "url"]);
  for (const flag of args.flags.keys()) if (!allowed.has(flag)) throw new Error(`Unknown variables option: --${flag}`);
  const name = args.positionals[1];
  if ((action === "list" && args.positionals.length !== 1) || (action !== "list" && (args.positionals.length !== 2 || !name || !variableNamePattern.test(name))))
    throw new Error("Usage: knotplane variables list --project <name-or-id> | --environment <name-or-id>\n       knotplane variables set NAME --value-stdin --project <name-or-id> | --environment <name-or-id>\n       knotplane variables unset NAME --project <name-or-id> | --environment <name-or-id>");
  const projectSelector = getFlag(args, "project"), environmentSelector = getFlag(args, "environment");
  if (Boolean(projectSelector) === Boolean(environmentSelector)) throw new Error("Select exactly one scope with --project or --environment");
  if (action === "list" && args.flags.has("value-stdin")) throw new Error("variables list does not accept --value-stdin");
  if (action === "set" && !hasFlag(args, "value-stdin")) throw new Error("variables set requires --value-stdin. Values are accepted only from standard input.");
  if (action === "unset" && args.flags.has("value-stdin")) throw new Error("variables unset does not accept --value-stdin");
  const client = await clientFor(args);
  const state = await client.state();
  const scope = projectSelector ? "projects" as const : "environments" as const;
  const target = projectSelector ? selectProject(state, projectSelector) : selectEnvironment(state, environmentSelector as string);
  const metadata = await client.sharedVariables(scope, target.id);
  if (action === "list") { process.stdout.write(JSON.stringify(metadata, null, 2) + "\n"); return; }
  if (action === "set") {
    const value = await readVariableValueFromStdin();
    process.stdout.write(JSON.stringify(await client.updateSharedVariables(scope, target.id, { version: metadata.version, set: { [name as string]: value } }), null, 2) + "\n");
    return;
  }
  process.stdout.write(JSON.stringify(await client.updateSharedVariables(scope, target.id, { version: metadata.version, unset: [name as string] }), null, 2) + "\n");
}

function syncNames(value: string | undefined, flag: "--services" | "--resources"): string[] {
  if (value === undefined) return [];
  const names = value.split(",");
  if (names.length === 0 || names.some((name) => name.length === 0 || name !== name.trim()))
    throw new Error(`${flag} must be a comma-separated list of names without empty entries`);
  if (new Set(names).size !== names.length) throw new Error(`${flag} cannot contain duplicates`);
  return names;
}

async function commandPreview(args: ParsedArgs): Promise<void> {
  const sourceSelector = getFlag(args, "from");
  const name = getFlag(args, "name");
  if (!sourceSelector || !name) throw new Error("Usage: knotplane preview --from <environment> --name <preview-name> [--ttl-hours 24]");
  const client = await clientFor(args);
  const source = selectEnvironment(await client.state(), sourceSelector, getFlag(args, "project"));
  const ttl = getFlag(args, "ttl-hours");
  const ttlHours = ttl === undefined ? undefined : Number(ttl);
  if (ttlHours !== undefined && (!Number.isFinite(ttlHours) || ttlHours <= 0)) throw new Error("--ttl-hours must be a positive number");
  process.stdout.write(JSON.stringify(await client.createPreview(source.id, name, ttlHours), null, 2) + "\n");
}

async function commandClose(args: ParsedArgs): Promise<void> {
  const previewId = args.positionals[0];
  if (!previewId) throw new Error("Usage: knotplane close <preview-environment-id>");
  const client = await clientFor(args);
  process.stdout.write(JSON.stringify(await client.closePreview(previewId), null, 2) + "\n");
}

async function commandGit(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0];
  const client = await clientFor(args);
  if (action === "list") { process.stdout.write(JSON.stringify((await client.state()).gitConnections ?? [], null, 2) + "\n"); return; }
  if (action === "repos") { process.stdout.write(JSON.stringify(await client.githubAppRepositories(), null, 2) + "\n"); return; }
  if (action === "unlink") {
    const id = args.positionals[1];
    if (!id) throw new Error("Usage: knotplane git unlink <connection-id>");
    await client.disconnectGitConnection(id);
    process.stdout.write("Git connection removed.\n");
    return;
  }
  if (action === "watch") {
    const id = args.positionals[1];
    if (!id || args.positionals.length !== 2 || !connectionIdPattern.test(id)) throw new Error("Usage: knotplane git watch <connection-id> --paths path[,path] | --all");
    const hasAll = args.flags.has("all");
    const all = hasFlag(args, "all");
    const paths = getFlag(args, "paths");
    if ((hasAll && !all) || (all && paths !== undefined) || (!all && paths === undefined)) throw new Error("Use exactly one of --paths path[,path] or --all");
    const watchPaths = all ? [] : parseGitWatchPaths(paths as string);
    process.stdout.write(JSON.stringify(await client.setGitWatchPaths(id, watchPaths), null, 2) + "\n");
    return;
  }
  if (action === "import") {
    const selector = args.positionals[1];
    if (!selector || args.positionals.length !== 2) throw new Error("Usage: knotplane git import <owner/repository> --environment <name-or-id> [--project name-or-id] [--name service-name] [--kind web|bot] [--port 3000] [--domain name[,name]] [--branch branch] [--subdirectory path] [--no-auto-deploy] [--no-previews]");
    const environmentSelector = getFlag(args, "environment");
    if (!environmentSelector) throw new Error("GitHub App import requires --environment");
    const state = await client.state();
    const environment = selectEnvironment(state, environmentSelector, getFlag(args, "project"));
    const repository = selectGitHubAppRepository(await client.githubAppRepositories(), selector);
    const kind = getFlag(args, "kind") ?? "web";
    if (kind !== "web" && kind !== "bot") throw new Error("--kind must be web or bot");
    const branch = getFlag(args, "branch") ?? repository.defaultBranch;
    if (!validGitBranch(branch)) throw new Error("GitHub branch is invalid");
    const explicitName = getFlag(args, "name");
    const name = explicitName === undefined ? importedServiceName(repository.repository) : explicitName;
    if (!importedServiceNamePattern.test(name)) throw new Error("Imported service name must use 1 to 63 lowercase letters, numbers, and hyphens");
    const subdirectory = getFlag(args, "subdirectory");
    if (subdirectory !== undefined && (!gitSubdirectoryPattern.test(subdirectory) || subdirectory.startsWith("/"))) throw new Error("Git subdirectory is invalid");
    const domains = parseDomains(getFlag(args, "domain"));
    if (kind === "bot" && (getFlag(args, "port") !== undefined || domains !== undefined)) throw new Error("Bot imports cannot define --port or --domain");
    const port = kind === "web" ? parsePort(getFlag(args, "port") ?? "3000") : undefined;
    const autoDeploy = importSwitch(args, "auto-deploy", "no-auto-deploy");
    const previews = importSwitch(args, "previews", "no-previews");
    const result = await client.importGitHubAppRepository({ environmentId: environment.id, installationId: repository.installationId, repositoryId: repository.repositoryId, name, kind, branch, ...(port === undefined ? {} : { port }), ...(domains === undefined ? {} : { domains }), ...(subdirectory === undefined ? {} : { subdirectory }), autoDeploy, previews });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (action !== "link") throw new Error("Usage: knotplane git <repos|list|unlink|watch|import|link>");
  const name = args.positionals[1];
  if (!name || args.positionals.length !== 2) throw new Error("Usage: knotplane git link <service> --repo owner/repository [--branch branch] [--auto-deploy] [--previews]");
  const appRepository = getFlag(args, "repo");
  if (appRepository !== undefined) {
    if (getFlag(args, "repository-id") !== undefined || hasFlag(args, "secret-stdin"))
      throw new Error("GitHub App links use --repo and do not accept --repository-id or --secret-stdin");
    const repository = selectGitHubAppRepository(await client.githubAppRepositories(), appRepository);
    const branch = getFlag(args, "branch") ?? repository.defaultBranch;
    if (!validGitBranch(branch)) throw new Error("GitHub branch is invalid");
    const service = resolveService(await client.state(), name, getFlag(args, "environment"), getFlag(args, "project"));
    const connection = await client.createGitHubAppConnection({ serviceId: service.id, installationId: repository.installationId, repositoryId: repository.repositoryId, branch, autoDeploy: hasFlag(args, "auto-deploy"), previews: hasFlag(args, "previews") });
    process.stdout.write(JSON.stringify(connection, null, 2) + "\n");
    return;
  }
  const repositoryId = Number(getFlag(args, "repository-id"));
  const branch = getFlag(args, "branch");
  if (!name || !Number.isSafeInteger(repositoryId) || repositoryId < 1 || !branch) throw new Error("A service, positive --repository-id and --branch are required");
  if (!validGitBranch(branch)) throw new Error("GitHub branch is invalid");
  if (!hasFlag(args, "secret-stdin")) throw new Error("Pass the webhook secret with --secret-stdin so it is not stored in shell history");
  const service = resolveService(await client.state(), name, getFlag(args, "environment"), getFlag(args, "project"));
  const secret = await readPasswordFromStdin();
  if (!secret) throw new Error("GitHub webhook secret is required");
  const connection = await client.createGitConnection({ serviceId: service.id, repositoryId, branch, secret, autoDeploy: hasFlag(args, "auto-deploy"), previews: hasFlag(args, "previews") });
  process.stdout.write(JSON.stringify(connection, null, 2) + "\n");
}

function selectGitHubAppRepository(repositories: readonly GitHubAppRepository[], selector: string): GitHubAppRepository {
  if (!githubRepositoryPattern.test(selector)) throw new Error("--repo must be an owner/repository name");
  const matches = repositories.filter((item) => item.repository.localeCompare(selector, undefined, { sensitivity: "accent" }) === 0);
  if (matches.length === 0) throw new Error(`GitHub App is not installed for repository: ${selector}`);
  if (matches.length > 1) throw new Error(`GitHub App repository ${selector} is ambiguous. Adjust the App installation first.`);
  return matches[0] as GitHubAppRepository;
}

function importSwitch(args: ParsedArgs, enabled: string, disabled: string): boolean {
  if (hasFlag(args, enabled) && hasFlag(args, disabled)) throw new Error(`--${enabled} and --${disabled} cannot be used together`);
  return !hasFlag(args, disabled);
}

function validGitBranch(value: string): boolean {
  return gitBranchPattern.test(value) && !value.includes("..") && !value.includes("//");
}

function importedServiceName(repository: string): string {
  const source = repository.split("/")[1] ?? "";
  const normalized = source.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63).replace(/-+$/g, "");
  if (!importedServiceNamePattern.test(normalized)) throw new Error("Repository name cannot become a valid service name. Pass --name with lowercase letters, numbers, and hyphens.");
  return normalized;
}

function parsePort(value: string): number {
  if (!/^[0-9]+$/.test(value)) throw new Error("--port must be an integer from 1 through 65535");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new Error("--port must be an integer from 1 through 65535");
  return port;
}

function parseDomains(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const domains = value.split(",").map((item) => item.trim().toLowerCase());
  if (!domains.length || domains.length > 20 || domains.some((domain) => !domainPattern.test(domain)) || new Set(domains).size !== domains.length)
    throw new Error("--domain must contain one to twenty unique DNS names separated by commas");
  return domains;
}

function parseGitWatchPaths(value: string): string[] {
  const paths = value.split(",");
  if (paths.length === 0 || paths.length > 32) throw new Error("--paths must contain one to 32 repository paths separated by commas");
  const unique = new Set<string>();
  for (const path of paths) {
    const characters = [...path];
    const segments = path.split("/");
    const forbidden = path.includes("\\") || path.includes(",") || /[\u0000-\u001F\u007F-\u009F*?\[\]{}]/.test(path);
    if (characters.length < 1 || characters.length > 256 || path !== path.trim() || path.startsWith("/") || path.endsWith("/") || forbidden || segments.some((segment) => !segment || segment === "." || segment === ".."))
      throw new Error("Git watch paths must be relative exact paths without globs, empty segments, or traversal");
    if (unique.has(path)) throw new Error("Git watch paths cannot contain duplicates");
    unique.add(path);
  }
  return paths;
}

/** Plans only a service's RPC contract/bindings; ordinary Change approval and
 * apply still govern protected Environments. `null` removes that declaration. */
async function commandRPC(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0];
  const name = args.positionals[1];
  if (action !== "plan" && action !== "usage") throw new Error("Usage: knotplane rpc <plan|usage> <service-name> --environment <name-or-id>");
  if (!name || args.positionals.length > 2) throw new Error(`Usage: knotplane rpc ${action} <service-name> --environment <name-or-id>`);
  const client = await clientFor(args);
  const service = resolveService(await client.state(), name, getFlag(args, "environment"), getFlag(args, "project"));
  if (action === "usage") {
    if (getFlag(args, "data") !== undefined || getFlag(args, "file") !== undefined || hasFlag(args, "stdin")) throw new Error("RPC usage does not accept input data");
    process.stdout.write(JSON.stringify(await client.serviceRPCUsage(service.id), null, 2) + "\n");
    return;
  }
  const raw = await platformInput(args);
  if (Object.keys(raw).some((key) => key !== "rpc" && key !== "rpcBindings")) throw new Error("RPC plan accepts only rpc and rpcBindings");
  if (raw.rpc !== undefined && raw.rpc !== null && (typeof raw.rpc !== "object" || Array.isArray(raw.rpc))) throw new Error("rpc must be an object or null");
  if (raw.rpcBindings !== undefined && raw.rpcBindings !== null && (typeof raw.rpcBindings !== "object" || Array.isArray(raw.rpcBindings))) throw new Error("rpcBindings must be an object or null");
  process.stdout.write(JSON.stringify(await client.planServiceRPC(service.id, raw as ServiceRPCPlan), null, 2) + "\n");
}

const platformDomains = new Set<PlatformDomain>([
  "groups", "grants", "databases", "documents", "buckets", "sites", "snapshots",
  "queues", "cron", "mail", "actors", "workflows", "templates", "policies", "pitr",
  "alerts", "workers", "sessions", "functions", "usage", "bindings", "app-tools", "scale", "plugins", "mcp",
  "s3", "access", "rate-limits", "http-cache", "streams", "pipelines", "analytics", "secrets", "flags", "ai-gateway", "vectors", "images", "browser",
]);

async function commandPlatformAlias(args: ParsedArgs, domain: PlatformDomain): Promise<void> {
  await commandPlatformRequest(args, domain, args.positionals[0] ?? "list", args.positionals.slice(1));
}

/** Secret plaintext is accepted only through standard input and never echoed.
 * List/revoke remain ordinary metadata-only Platform calls. */
async function commandSecrets(args: ParsedArgs): Promise<void> {
  const action = args.positionals[0];
  if (action !== "create" && action !== "rotate") {
    await commandPlatformAlias(args, "secrets");
    return;
  }
  if (args.positionals.length !== 1 || !hasFlag(args, "value-stdin") || getFlag(args, "data") !== undefined || getFlag(args, "file") !== undefined || hasFlag(args, "stdin")) throw new Error(`Usage: knotplane secrets ${action} --environment <name-or-id> --group GROUP_ID ${action === "create" ? "--name NAME --service-id SERVICE_ID" : "--secret-id SECRET_ID"} --value-stdin [--expires-in-seconds 3600]`);
  const selector = getFlag(args, "environment"), groupId = getFlag(args, "group");
  if (!selector || !groupId) throw new Error("--environment and --group are required for secrets");
  const expires = getFlag(args, "expires-in-seconds"), expiresInSeconds = expires === undefined ? undefined : Number(expires);
  if (expiresInSeconds !== undefined && (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds < 60)) throw new Error("--expires-in-seconds must be an integer of at least 60");
  const value = await readVariableValueFromStdin();
  if (!value) throw new Error("Secret value cannot be empty");
  const client = await clientFor(args), environment = selectEnvironment(await client.state(), selector, getFlag(args, "project"));
  const input: PlatformRequest = action === "create"
    ? { environmentId: environment.id, groupId, name: getRequiredFlag(args, "name"), serviceId: getRequiredFlag(args, "service-id"), value, ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }) }
    : { environmentId: environment.id, groupId, secretId: getRequiredFlag(args, "secret-id"), value, ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }) };
  const result = await client.platform("secrets", action, input);
  if (isPlatformApprovalRequired(result)) process.stdout.write(JSON.stringify({ approvalRequired: true, domain: "secrets", action, environmentId: environment.id, groupId, approval: result.approval }, null, 2) + "\n");
  else process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

function getRequiredFlag(args: ParsedArgs, name: string): string {
  const value = getFlag(args, name);
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

async function commandRecovery(args: ParsedArgs): Promise<void> {
  const area = args.positionals[0];
  if (area !== "policies" && area !== "pitr" && area !== "alerts") throw new Error("Usage: knotplane recovery <policies|pitr|alerts> <action> --environment <name-or-id>");
  await commandPlatformRequest(args, area, args.positionals[1] ?? "list", args.positionals.slice(2));
}

/** Runs a scoped Platform request. Complex values are JSON, never inferred from shell fragments. */
async function commandPlatform(args: ParsedArgs): Promise<void> {
  const domain = args.positionals[0] as PlatformDomain | undefined;
  if (!domain || !platformDomains.has(domain)) throw new Error("Usage: knotplane platform <domain> <action> --environment <name-or-id> [--group <id>] [--data JSON|--file input.json|--stdin]");
  await commandPlatformRequest(args, domain, args.positionals[1] ?? "list", args.positionals.slice(2));
}

async function commandPlatformRequest(args: ParsedArgs, domain: PlatformDomain, action: string, ignored: string[]): Promise<void> {
  if (ignored.length > 0) throw new Error("Platform request values must be passed with --data, --file, or --stdin");
  if (!/^[a-z][A-Za-z0-9_-]{0,62}$/.test(action)) throw new Error("Platform action is invalid");
  if ((domain === "ai-gateway" && action === "configure") || (domain === "s3" && (action === "create" || action === "update"))) {
    if (!hasFlag(args, "stdin") || getFlag(args, "data") !== undefined || getFlag(args, "file") !== undefined) throw new Error(`${domain}.${action} may include provider credentials; pass its JSON only with --stdin`);
  }
  const environmentSelector = getFlag(args, "environment");
  if (!environmentSelector) throw new Error("--environment is required for platform operations");
  const client = await clientFor(args);
  const environment = selectEnvironment(await client.state(), environmentSelector, getFlag(args, "project"));
  const groupId = getFlag(args, "group");
  const approvalId = getFlag(args, "approval-id");
  const approvalHash = getFlag(args, "approval-hash");
  if ((approvalId === undefined) !== (approvalHash === undefined)) throw new Error("Pass both --approval-id and --approval-hash");
  if (approvalId !== undefined && (getFlag(args, "data") !== undefined || getFlag(args, "file") !== undefined || hasFlag(args, "stdin"))) {
    throw new Error("An approval request cannot include --data, --file, or --stdin; the reviewed request is stored server-side");
  }
  const supplied = approvalId === undefined ? await platformInput(args) : {};
  // Keep the pre-artifact sandbox command shape usable while making the
  // bounded no-output choice explicit to the Platform API.
  const input = domain === "sessions" && action === "sandbox" && supplied.artifacts === undefined
    ? { ...supplied, artifacts: [] }
    : supplied;
  const request: PlatformRequest = { ...input, environmentId: environment.id, ...(groupId === undefined ? {} : { groupId }) };
  const result = approvalId === undefined
    ? await client.platform(domain, action, request)
    : await client.approvePlatform(domain, action, request, { id: approvalId, specHash: approvalHash as string, expiresAt: 0 });
  if (isPlatformApprovalRequired(result)) {
    process.stdout.write(JSON.stringify({ approvalRequired: true, domain, action, environmentId: environment.id, groupId: groupId ?? null, approval: result.approval }, null, 2) + "\n");
    process.stdout.write(`Review then rerun this domain/action without input data using --approval-id ${result.approval.id} --approval-hash ${result.approval.specHash}.\n`);
    return;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

async function platformInput(args: ParsedArgs): Promise<Record<string, unknown>> {
  const inline = getFlag(args, "data");
  const file = getFlag(args, "file");
  const stdin = hasFlag(args, "stdin");
  if (Number(inline !== undefined) + Number(file !== undefined) + Number(stdin) > 1) throw new Error("Use only one of --data, --file, or --stdin");
  const raw = inline ?? (file === undefined ? (stdin ? await readPasswordFromStdin() : "{}") : await readFile(resolve(process.cwd(), file), "utf8"));
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error("Platform input must be a JSON object"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Platform input must be a JSON object");
  return value as Record<string, unknown>;
}

type JsonRpcRequest = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type McpTool = { name: string; description: string; inputSchema: Record<string, unknown> };

/**
 * Minimal MCP stdio server. The wire stays JSON-RPC newline-delimited and
 * exposes only the explicitly declared read tools and Change proposal tool.
 */
async function commandMcp(args: ParsedArgs): Promise<void> {
  const selector = getFlag(args, "environment");
  if (!selector) throw new Error("knotplane mcp requires --environment <name-or-id>");
  const client = await clientFor(args);
  const environment = selectEnvironment(await client.state(), selector, getFlag(args, "project"));
  const groupId = getFlag(args, "group");
  const write = (message: Record<string, unknown>): void => { process.stdout.write(JSON.stringify(message) + "\n"); };
  const reply = (id: unknown, result: Record<string, unknown>): void => write({ jsonrpc: "2.0", id, result });
  const failure = (id: unknown, code: number, message: string): void => write({ jsonrpc: "2.0", id, error: { code, message } });
  // An MCP client gets an inspection-only server unless the user deliberately
  // enables Change proposals for this invocation.  Proposals still only draft
  // a Change; they cannot approve or apply one.
  const tools = await mcpTools(client, environment.id, groupId, hasFlag(args, "allow-propose"));
  const publishedTools = new Set(tools.map((tool) => tool.name));
  const lineReader = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let initializeRequested = false;
  let initialized = false;
  for await (const line of lineReader) {
    let request: JsonRpcRequest;
    try { request = JSON.parse(line) as JsonRpcRequest; }
    catch { failure(null, -32700, "Parse error"); continue; }
    if (!request || typeof request !== "object" || Array.isArray(request)) { failure(null, -32600, "Invalid Request"); continue; }
    const id = request.id;
    if (request.jsonrpc !== "2.0" || typeof request.method !== "string") { if (id !== undefined) failure(id, -32600, "Invalid Request"); continue; }
    try {
      if (request.method === "initialize") {
        initializeRequested = true;
        reply(id, { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "knotplane", version: "0.0.1" } });
        continue;
      }
      if (request.method === "notifications/initialized") {
        if (!initializeRequested) throw new Error("Initialize must be called before initialized notification");
        initialized = true;
        continue;
      }
      if (!initialized && (request.method === "tools/list" || request.method === "tools/call")) throw new Error("MCP client must send notifications/initialized first");
      if (request.method === "tools/list") { reply(id, { tools }); continue; }
      if (request.method === "tools/call") {
        const params = request.params;
        if (!params || typeof params !== "object" || Array.isArray(params)) throw new Error("Invalid tool call");
        const raw = params as { name?: unknown; arguments?: unknown };
        if (typeof raw.name !== "string") throw new Error("Tool name is required");
        if (raw.arguments !== undefined && (!raw.arguments || typeof raw.arguments !== "object" || Array.isArray(raw.arguments))) throw new Error("Tool arguments must be a JSON object");
        if (!publishedTools.has(raw.name)) throw new Error("Unknown Knotplane MCP tool");
        const arguments_ = (raw.arguments ?? {}) as Record<string, unknown>;
        const result = await callMcpTool(client, environment.id, groupId, raw.name, arguments_);
        reply(id, { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
        continue;
      }
      if (id !== undefined) failure(id, -32601, "Method not found");
    } catch (error) { if (id !== undefined) failure(id, -32000, error instanceof Error ? error.message : "Knotplane MCP error"); }
  }
}

async function mcpTools(client: ControlClient, environmentId: string, groupId: string | undefined, allowPropose: boolean): Promise<McpTool[]> {
  const listed = await client.platform<Array<{ name: string; description?: string; action?: string; readOnly?: boolean; inputSchema?: Record<string, unknown> }>>("mcp", "list", { environmentId, ...(groupId === undefined ? {} : { groupId }) });
  if (isPlatformApprovalRequired(listed)) throw new Error("MCP discovery unexpectedly requires approval");
  return listed
    .filter((tool) => allowPropose || tool.readOnly !== false)
    .map((tool) => ({
      name: tool.name,
      description: tool.description ?? tool.name,
      inputSchema: tool.inputSchema ?? mcpInputSchema(tool.action),
    }));
}

function mcpInputSchema(action: string | undefined): Record<string, unknown> {
  if (action === "changes.plan") {
    return {
      type: "object",
      properties: { resources: { type: "array" }, services: { type: "array" }, actions: { type: "array" } },
      additionalProperties: false,
    };
  }
  if (action === "ai.propose") {
    return {
      type: "object",
      properties: { request: { type: "string", minLength: 1, maxLength: 4096 } },
      required: ["request"],
      additionalProperties: false,
    };
  }
  return { type: "object", additionalProperties: false };
}

function aiProposalInput(input: Record<string, unknown>): { request: string } {
  if (Object.keys(input).length !== 1 || typeof input.request !== "string")
    throw new Error("AI Change plan requires exactly one string request");
  const request = input.request.trim();
  if (!request || Buffer.byteLength(request) > 4 * 1024)
    throw new Error("AI Change plan request must contain 1 to 4096 bytes");
  if (/\b(?:secret|password|token|credential|authorization|api[ _-]?key)\b/i.test(request))
    throw new Error("AI Change plan request cannot contain secret material");
  return { request };
}

async function callMcpTool(client: ControlClient, environmentId: string, groupId: string | undefined, name: string, input: Record<string, unknown>): Promise<unknown> {
  const shared = { environmentId, ...(groupId === undefined ? {} : { groupId }) };
  const inspect = new Map<string, string>([
    ["knotplane_environment_inspect", "environment.inspect"],
    ["knotplane_services_list", "services.list"],
    ["knotplane_resources_list", "resources.list"],
  ]);
  if (inspect.has(name)) return client.platformValue("mcp", "inspect", { ...shared, tool: inspect.get(name) });
  if (name === "knotplane_changes_plan") {
    const result = await client.platform("mcp", "propose", { ...shared, payload: input });
    if (isPlatformApprovalRequired(result)) return { approvalRequired: true, approval: result.approval };
    return result;
  }
  if (name === "knotplane_ai_changes_plan") {
    const result = await client.platform("mcp", "ai_propose", { ...shared, ...aiProposalInput(input) });
    if (isPlatformApprovalRequired(result)) return { approvalRequired: true, approval: result.approval };
    return result;
  }
  throw new Error("Unknown Knotplane MCP tool");
}

async function commandGenerate(args: ParsedArgs): Promise<void> {
  const config = await loadProject(args);
  const output = resolve(process.cwd(), getFlag(args, "out") ?? "knotplane.generated.ts");
  const service = selectConfigService(config, getFlag(args, "service"));
  const resources = config.resources ?? {};
  const resourceBindings = Object.entries(service.bindings ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  const serviceBindings = Object.entries(service.bindings ?? {}).filter((entry): entry is [string, { service: string }] => typeof entry[1] === "object" && entry[1] !== null && "service" in entry[1]);
  const rpcBindings = rpcBindingsForService(config, service);
  const privateWebServices = Object.entries(config.services)
    .filter(([name, definition]) => name !== getConfigServiceName(config, service) && definition.kind === "web" && isPrivateDnsServiceName(name))
    .map(([name, definition]) => [name, definition.port] as const);
  const lines = [
    "// Generated by knotplane generate. Do not edit.",
    serviceBindings.length > 0 && privateWebServices.length > 0 ? "import { bindings, privateService, service, serviceOrigin } from \"@knotplane/sdk\";" : serviceBindings.length > 0 ? "import { bindings, service, serviceOrigin } from \"@knotplane/sdk\";" : privateWebServices.length > 0 ? "import { bindings, privateService } from \"@knotplane/sdk\";" : "import { bindings } from \"@knotplane/sdk\";",
    ...(rpcBindings.length > 0 ? ["import { rpcClient } from \"@knotplane/rpc\";"] : []),
    "",
    serviceBindings.length > 0 || rpcBindings.length > 0 ? "const resourceEnv = bindings({" : "export const env = bindings({"
  ];
  for (const [alias, resourceName] of resourceBindings.sort(([left], [right]) => left.localeCompare(right))) {
    const resource = resourceName ? resources[resourceName] : undefined;
    if (!resource) throw new Error(`Binding ${alias} does not resolve to a resource`);
    lines.push(`  ${JSON.stringify(alias)}: ${JSON.stringify(resource.type)},`);
  }
  lines.push("} as const);");
  if (serviceBindings.length > 0 || rpcBindings.length > 0) {
    lines.push("");
    lines.push("export const env = Object.freeze({");
    lines.push("  ...resourceEnv,");
    for (const [alias] of serviceBindings.sort(([left], [right]) => left.localeCompare(right))) {
      lines.push(`  ${JSON.stringify(alias)}: serviceOrigin(process.env[${JSON.stringify(alias)}], ${JSON.stringify(alias)}),`);
    }
    for (const { alias, binding, methods } of rpcBindings.sort((left, right) => left.alias.localeCompare(right.alias))) {
      lines.push(`  ${JSON.stringify(alias)}: rpcClient(${JSON.stringify(alias)}, { service: ${JSON.stringify(binding.service)}, version: ${JSON.stringify(binding.version)}, methods: ${JSON.stringify(methods)} } as const),`);
    }
    lines.push("} as const);");
    if (serviceBindings.length > 0) {
      lines.push("");
      lines.push("export const services = Object.freeze({");
      for (const [alias] of serviceBindings.sort(([left], [right]) => left.localeCompare(right))) {
        lines.push(`  ${JSON.stringify(alias)}: service(env[${JSON.stringify(alias)}]),`);
      }
      lines.push("} as const);");
    }
  }
  if (privateWebServices.length > 0) {
    lines.push("");
    lines.push("/** Other web services on this environment's private network. No Binding is needed. */");
    lines.push("export const privateServices = Object.freeze({");
    for (const [name, port] of privateWebServices.sort(([left], [right]) => left.localeCompare(right))) {
      lines.push(`  ${JSON.stringify(name)}: privateService(${JSON.stringify(name)}, ${port}),`);
    }
    lines.push("} as const);");
  }
  await writeFile(output, lines.join("\n") + "\n", { encoding: "utf8", mode: 0o644 });
  process.stdout.write(`Generated ${output}\n`);
}

function isPrivateDnsServiceName(value: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
}

function getConfigServiceName(config: ProjectDefinition, definition: ProjectDefinition["services"][string]): string {
  const match = Object.entries(config.services).find(([, candidate]) => candidate === definition)?.[0];
  if (!match) throw new Error("Service is not part of this configuration");
  return match;
}

function rpcBindingsForService(config: ProjectDefinition, definition: ProjectDefinition["services"][string]): Array<{ alias: string; binding: NonNullable<ProjectDefinition["services"][string]["rpcBindings"]>[string]; methods: Record<string, unknown> }> {
  return Object.entries(definition.rpcBindings ?? {}).map(([alias, binding]) => {
    const target = config.services[binding.service];
    const methods = target?.rpc?.versions[binding.version];
    if (!methods) throw new Error(`RPC binding ${alias} has no declared target contract`);
    const selected = Object.fromEntries(binding.methods.map((method) => {
      const contract = methods[method];
      if (!contract) throw new Error(`RPC binding ${alias} has no declared method ${method}`);
      return [method, contract];
    }));
    return { alias, binding, methods: selected };
  });
}

async function ensureProject(client: ControlClient, state: ProjectState, name: string): Promise<{ id: string; name: string }> {
  return state.projects.find((item) => item.name === name) ?? client.createProject(name);
}

async function ensureEnvironment(client: ControlClient, state: ProjectState, projectId: string, name: string): Promise<{ id: string; projectId: string; name: string }> {
  return state.environments.find((item) => item.projectId === projectId && item.name === name) ?? client.createEnvironment(projectId, name);
}

function serviceDeployment(definition: ProjectDefinition["services"][string], resourceIds: Map<string, string>): ServiceDeployment {
  const bindings = Object.fromEntries(Object.entries(definition.bindings ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string").map(([alias, resourceName]) => [alias, resourceIds.get(resourceName) ?? fail(`Unknown resource ${resourceName}`)]));
  const links = Object.fromEntries(Object.entries(definition.bindings ?? {}).filter((entry): entry is [string, { service: string }] => typeof entry[1] === "object" && entry[1] !== null && "service" in entry[1]).map(([alias, link]) => [alias, link.service]));
  const variables = definition.variables === undefined ? undefined : Object.fromEntries(Object.entries(definition.variables).map(([name, value]) => [name, resolveEnvironmentReference(value)]));
  return { image: definition.image, git: definition.git, kind: definition.kind, port: definition.port, domains: definition.domains, ...(variables === undefined ? {} : { variables }), ...(definition.preDeploy === undefined ? {} : { preDeploy: definition.preDeploy }), ...(definition.command === undefined ? {} : { command: definition.command }), bindings, links, ...(definition.rpc === undefined ? {} : { rpc: definition.rpc }), ...(definition.rpcBindings === undefined ? {} : { rpcBindings: definition.rpcBindings }), limits: definition.limits, volumes: definition.volumes };
}

function configChange(config: ProjectDefinition, environmentId: string): ChangeRequest {
  const resources = Object.entries(config.resources ?? {}).map(([logicalName, resource]) => ({ name: resource.name ?? defaultResourceName(logicalName), type: resource.type, ...(resource.pool === undefined ? {} : { pool: resource.pool }) }));
  const resourceNames = new Map(Object.entries(config.resources ?? {}).map(([logicalName, resource]) => [logicalName, resource.name ?? defaultResourceName(logicalName)]));
  const services = orderedServiceEntries(config).map(([name, service]) => ({
    name,
    image: service.image,
    git: service.git,
    kind: service.kind ?? "bot",
    port: service.port,
    domains: service.domains,
    ...(service.variables === undefined ? {} : { variables: Object.fromEntries(Object.entries(service.variables).map(([key, value]) => [key, resolveEnvironmentReference(value)])) }),
    ...(service.preDeploy === undefined ? {} : { preDeploy: service.preDeploy }),
    ...(service.command === undefined ? {} : { command: service.command }),
    bindings: Object.fromEntries(Object.entries(service.bindings ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string").map(([alias, logicalName]) => [alias, resourceNames.get(logicalName) ?? fail(`Unknown resource ${logicalName}`)])),
    links: Object.fromEntries(Object.entries(service.bindings ?? {}).filter((entry): entry is [string, { service: string }] => typeof entry[1] === "object" && entry[1] !== null && "service" in entry[1]).map(([alias, link]) => [alias, link.service])),
    ...(service.rpc === undefined ? {} : { rpc: service.rpc }),
    ...(service.rpcBindings === undefined ? {} : { rpcBindings: service.rpcBindings }),
    limits: service.limits,
    volumes: service.volumes
  }));
  return { environmentId, resources, services };
}

function orderedServiceEntries(config: ProjectDefinition): Array<[string, ProjectDefinition["services"][string]]> {
  const entries = Object.entries(config.services);
  const byName = new Map(entries);
  const output: Array<[string, ProjectDefinition["services"][string]]> = [];
  const visited = new Set<string>();
  const visit = (name: string): void => {
    if (visited.has(name)) return;
    const service = byName.get(name);
    if (!service) throw new Error(`Unknown linked service ${name}`);
    visited.add(name);
    for (const item of Object.values(service.bindings ?? {})) if (typeof item === "object" && item !== null && "service" in item) visit(item.service);
    for (const binding of Object.values(service.rpcBindings ?? {})) visit(binding.service);
    output.push([name, service]);
  };
  for (const [name] of entries) visit(name);
  return output;
}

/** A cycle needs a single Change so the Control Plane validates and applies its complete graph. */
export function hasServiceBindingCycle(config: ProjectDefinition): boolean {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (name: string): boolean => {
    if (visiting.has(name)) return true;
    if (visited.has(name)) return false;
    visiting.add(name);
    const service = config.services[name];
    if (!service) return false;
    for (const binding of Object.values(service.bindings ?? {})) {
      if (typeof binding === "object" && binding !== null && "service" in binding && visit(binding.service)) return true;
    }
    for (const binding of Object.values(service.rpcBindings ?? {})) if (visit(binding.service)) return true;
    visiting.delete(name);
    visited.add(name);
    return false;
  };
  return Object.keys(config.services).some(visit);
}

/** RPC provider contracts and grants are stored atomically: a caller must
 * never be deployed between a provider revision and its matching grant. */
function hasRPCDeploymentConfiguration(config: ProjectDefinition): boolean {
  return Object.values(config.services).some((service) => service.rpc !== undefined || service.rpcBindings !== undefined);
}

function isProtected(environment: Environment): boolean { return environment.protected === true || /^(production|prod)$/i.test(environment.name); }

function selectEnvironment(state: ProjectState, selector: string, projectSelector?: string): Environment {
  let environments = state.environments;
  if (projectSelector) {
    const projects = state.projects.filter((item) => item.id === projectSelector || item.name === projectSelector);
    if (projects.length === 0) throw new Error(`Project not found: ${projectSelector}`);
    if (projects.length > 1) throw new Error(`Project selector is ambiguous: ${projectSelector}`);
    environments = environments.filter((item) => item.projectId === projects[0]?.id);
  }
  const matches = environments.filter((item) => item.id === selector || item.name === selector);
  if (matches.length === 0) throw new Error(`Environment not found: ${selector}`);
  if (matches.length > 1) throw new Error(`Environment ${selector} is ambiguous. Use its ID.`);
  return matches[0] as Environment;
}

function selectProject(state: ProjectState, selector: string): { id: string; name: string } {
  const matches = state.projects.filter((item) => item.id === selector || item.name === selector);
  if (matches.length === 0) throw new Error(`Project not found: ${selector}`);
  if (matches.length > 1) throw new Error(`Project ${selector} is ambiguous. Use its ID.`);
  return matches[0] as { id: string; name: string };
}

function defaultResourceName(logicalName: string): string {
  const value = logicalName.toLowerCase().replace(/_/g, "-");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) throw new Error(`Resource key needs a lowercase platform name: ${logicalName}`);
  return value;
}

export function resolveService(state: ProjectState, name: string, environmentSelector: string | undefined, projectSelector: string | undefined): ProjectState["services"][number] {
  if (!serviceNamePattern.test(name)) throw new Error("Service name must be 1 to 80 safe characters");
  let candidates = state.services.filter((item) => item.name === name);
  let environments = state.environments;
  if (projectSelector) {
    const projects = state.projects.filter((item) => item.id === projectSelector || item.name === projectSelector);
    if (projects.length === 0) throw new Error(`Project not found: ${projectSelector}`);
    if (projects.length > 1) throw new Error(`Project selector is ambiguous: ${projectSelector}`);
    const projectId = projects[0]?.id;
    environments = environments.filter((item) => item.projectId === projectId);
  }
  if (environmentSelector) {
    environments = environments.filter((item) => item.id === environmentSelector || item.name === environmentSelector);
    if (environments.length === 0) throw new Error(`Environment not found: ${environmentSelector}`);
  }
  const environmentIds = new Set(environments.map((item) => item.id));
  candidates = candidates.filter((item) => environmentIds.has(item.environmentId));
  if (candidates.length === 0) throw new Error(`Service not found: ${name}`);
  if (candidates.length > 1) throw new Error(`Service ${name} is ambiguous. Pass --project and --environment, or an environment ID.`);
  return candidates[0] as ProjectState["services"][number];
}

export function resolvePostgreSQLResource(state: ProjectState, name: string, environmentSelector: string | undefined, projectSelector: string | undefined): ProjectState["resources"][number] {
  if (!serviceNamePattern.test(name)) throw new Error("Resource name must be 1 to 80 safe characters");
  let environments = state.environments;
  if (projectSelector) {
    const projects = state.projects.filter((item) => item.id === projectSelector || item.name === projectSelector);
    if (projects.length === 0) throw new Error(`Project not found: ${projectSelector}`);
    if (projects.length > 1) throw new Error(`Project selector is ambiguous: ${projectSelector}`);
    environments = environments.filter((item) => item.projectId === projects[0]?.id);
  }
  if (environmentSelector) {
    environments = environments.filter((item) => item.id === environmentSelector || item.name === environmentSelector);
    if (environments.length === 0) throw new Error(`Environment not found: ${environmentSelector}`);
  }
  const environmentIds = new Set(environments.map((item) => item.id));
  const candidates = state.resources.filter((item) => item.name === name && item.type === "postgresql" && environmentIds.has(item.environmentId));
  if (candidates.length === 0) throw new Error(`PostgreSQL resource not found: ${name}`);
  if (candidates.length > 1) throw new Error(`PostgreSQL resource ${name} is ambiguous. Pass --project and --environment, or an environment ID.`);
  return candidates[0] as ProjectState["resources"][number];
}

function selectedEnvironmentIds(state: ControlState, environmentSelector: string | undefined, projectSelector: string | undefined): Set<string> | null {
  if (environmentSelector) return new Set([selectEnvironment(state, environmentSelector, projectSelector).id]);
  if (!projectSelector) return null;
  const projects = state.projects.filter((item) => item.id === projectSelector || item.name === projectSelector);
  if (projects.length === 0) throw new Error(`Project not found: ${projectSelector}`);
  if (projects.length > 1) throw new Error(`Project selector is ambiguous: ${projectSelector}`);
  return new Set(state.environments.filter((item) => item.projectId === projects[0]?.id).map((item) => item.id));
}

export function filterBackups<Backup extends { environmentId: string; targetEnvironmentId?: string | null }>(backups: Backup[], environmentIds: Set<string> | null): Backup[] {
  return backups.filter((job) => environmentIds === null || environmentIds.has(job.environmentId) || (job.targetEnvironmentId !== undefined && job.targetEnvironmentId !== null && environmentIds.has(job.targetEnvironmentId)));
}

function formatBytes(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) return "-";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

function selectConfigService(config: ProjectDefinition, selector: string | undefined): ProjectDefinition["services"][string] {
  const entries = Object.entries(config.services);
  if (selector) {
    if (!serviceNamePattern.test(selector)) throw new Error("Service name must be 1 to 80 safe characters");
    const service = config.services[selector];
    if (!service) throw new Error(`Service not found in configuration: ${selector}`);
    return service;
  }
  if (entries.length !== 1) throw new Error("Configuration defines multiple services. Pass --service <name>.");
  return entries[0]?.[1] as ProjectDefinition["services"][string];
}

function resolveEnvironmentReference(value: string): string {
  const match = value.match(/^\$\{env\.([A-Za-z_][A-Za-z0-9_]*)\}$/) ?? value.match(/^\$env\.([A-Za-z_][A-Za-z0-9_]*)$/);
  if (!match) return value;
  const resolved = process.env[match[1] as string];
  if (resolved === undefined) throw new Error(`Environment variable is not set: ${match[1]}`);
  if (resolved.length > 8_192 || resolved.includes("\0")) throw new Error(`Environment variable is invalid: ${match[1]}`);
  return resolved;
}

function preflightEnvironmentReferences(config: ProjectDefinition): void {
  for (const [serviceName, service] of Object.entries(config.services)) {
    for (const value of Object.values(service.variables ?? {})) {
      try { resolveEnvironmentReference(value); }
      catch (error) { throw new Error(`Service ${serviceName}: ${error instanceof Error ? error.message : "invalid environment variable"}`); }
    }
  }
}

function fail(message: string): never { throw new Error(message); }

async function loadProject(args: ParsedArgs): Promise<ProjectDefinition> {
  const file = resolve(process.cwd(), args.positionals[0] ?? "knotplane.config.json");
  let project: unknown;
  if (file.endsWith(".json")) project = JSON.parse(await readFile(file, "utf8"));
  else {
    if (!hasFlag(args, "trust-ts")) throw new Error("Loading executable TypeScript requires --trust-ts");
    const imported = await import(pathToFileURL(file).href) as { default?: unknown };
    project = imported.default;
  }
  validateProject(project);
  return project;
}

function printHelp(): void {
  process.stdout.write([
    "Knotplane CLI", "", "Commands",
    "  init [--file knotplane.config.json]",
    "  dev [--file knotplane.config.json] [--url http://127.0.0.1:4310/api/v1] [--remote] [--run --command-json '[\"npm\",\"run\",\"dev\"]']",
    "  link --project <name-or-id> --environment <name-or-id> [--url URL]",
    "  env pull --project <name-or-id> --environment <name-or-id> [--out .knotplane/environment.json]",
    "  env push <snapshot.json> --project <name-or-id> --environment <name-or-id> (--set NAME --value-stdin | --unset NAME)",
    "  export --project <name-or-id> --environment <name-or-id> [--out knotplane.export.json]",
    "  import <config.json|config.ts --trust-ts> [--apply] [--url URL]",
    "  drift [config.json|config.ts --trust-ts] [--url URL]",
    "  login [--url URL] [--password-stdin]",
    "  logout [--url URL]",
    "  team <list|login|redeem|invite|revoke|remove> ... [--url URL] (redeem uses --token-stdin JSON)",
    "  metrics [--url URL] | audit [--limit 100] [--url URL]",
    "  otlp export [--url URL]",
    "  state [--url URL]",
    "  plan [config.json|config.ts --trust-ts] [--url URL]",
    "  deploy [config.json|config.ts --trust-ts] [--url URL]",
    "  changes [list|show|approve|reject|apply|retry|discard] [change-id] [--url URL]",
    "  sync --from environment --to environment [--services api,web] [--resources db] [--project name-or-id] [--url URL]",
    "  variables list --project name-or-id | --environment name-or-id [--url URL]",
    "  variables set NAME --value-stdin --project name-or-id | --environment name-or-id [--url URL]",
    "  variables unset NAME --project name-or-id | --environment name-or-id [--url URL]",
    "  preview --from environment --name preview-name [--project name-or-id] [--ttl-hours 24] [--url URL]",
    "  close <preview-environment-id> [--url URL]",
    "  git repos [--url URL]",
    "  git watch <connection-id> --paths path[,path] | --all [--url URL]",
    "  git import <owner/repository> --environment name-or-id [--project name-or-id] [--name service-name] [--kind web|bot] [--port 3000] [--domain name[,name]] [--branch branch] [--subdirectory path] [--no-auto-deploy] [--no-previews]",
    "  git link <service> --repo owner/repository [--branch branch] [--auto-deploy] [--previews]",
    "  git link <service> --repository-id id --branch branch --secret-stdin [--auto-deploy] [--previews]",
    "  git list | unlink <connection-id> [--url URL]",
    "  logs <service-name> [--project name-or-id] [--environment name-or-id] [--tail 100] [--url URL]",
    "  rollback <service-name> [--project name-or-id] [--environment name-or-id] [--url URL]",
    "  restart <service-name> [--project name-or-id] [--environment name-or-id] [--url URL]",
    "  console <service-name> --command-json '[\"program\",\"arg\"]' [--project name-or-id] [--environment name-or-id] [--url URL]",
    "  tunnel <service-name> [--port service-port] [--ttl-ms milliseconds] [--project name-or-id] [--environment name-or-id] [--url URL]",
    "  backup <postgresql-resource> [--project name-or-id] [--environment name-or-id] [--json] [--url URL]",
    "  backups [--project name-or-id] [--environment name-or-id] [--json] [--url URL]",
    "  restore <backup-id> --environment <new-environment-name> [--json] [--url URL]",
    "  volume-backups list <service> [--project name-or-id] [--environment name-or-id] [--json] [--url URL]",
    "  volume-backups create <service> --volume <name> [--project name-or-id] [--environment name-or-id] [--json] [--url URL]",
    "  volume-backups restore <backup-id> --target-service <service> --target-environment <name-or-id> --volume <name> [--project name-or-id] [--json] [--url URL]",
    "  volume-backups verify <backup-id> [--json] [--url URL]",
    "  volume-backups delete <backup-id> --confirm [--json] [--url URL]",
    "  volume-backups policy <list|set|remove> ... (set: <service> --volume <name> --interval-minutes <n> --retain <n>) [--url URL]",
    "  platform <domain> <action> --environment <name-or-id> [--group ID] [--data JSON|--file input.json|--stdin]",
    "  rpc <plan|usage> <service-name> --environment <name-or-id> [--project name-or-id] [--data JSON]",
    "  group | grant | queue | cron | mail | template | database | document | bucket | site | snapshot | worker | session | function | workflow | actor | scale | tool | app-tool <action> --environment <name-or-id>",
    "  s3 | access | rate-limits | http-cache | streams | pipelines | analytics | flags | ai | vectors | images | browser <action> --environment <name-or-id> --group GROUP_ID",
    "  secrets <create|rotate|revoke|list> --environment <name-or-id> --group GROUP_ID (create/rotate require --value-stdin)",
    "  sandbox --environment <name-or-id> --data '{\"sessionId\":\"SESSION_ID\",\"command\":[\"npm\",\"run\",\"build\"],\"artifacts\":[\"dist/index.html\"]}'",
    "  session preview --environment <name-or-id> --data '{\"sessionId\":\"SESSION_ID\",\"paths\":[\"dist/index.html\"]}'",
    "  recovery <policies|pitr|alerts> <action> --environment <name-or-id>",
    "  mcp --environment <name-or-id> [--group ID] [--allow-propose] [--url URL]",
    "  generate [config.json|config.ts --trust-ts] [--service name] [--out knotplane.generated.ts]",
    "",
  ].join("\n"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    const message = error instanceof KnotplaneApiError || error instanceof Error ? error.message : "Unknown failure";
    process.stderr.write(`knotplane: ${message}\n`);
    process.exitCode = 1;
  });
}
