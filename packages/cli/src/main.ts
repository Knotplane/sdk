#!/usr/bin/env node
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validateProject } from "@knotplane/config";
import type { ProjectDefinition, ProjectState } from "@knotplane/core";
import { ControlClient, KnotplaneApiError, type ServiceDeployment } from "@knotplane/sdk";

type ParsedArgs = { command: string | undefined; positionals: string[]; flags: Map<string, string | true> };
type SessionFile = { url: string; cookie: string };
const serviceNamePattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/;

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  switch (args.command) {
    case "init": await commandInit(args); return;
    case "login": await commandLogin(args); return;
    case "logout": await commandLogout(args); return;
    case "state": await commandState(args); return;
    case "deploy": await commandDeploy(args); return;
    case "logs": await commandLogs(args); return;
    case "rollback": await commandRollback(args); return;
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

async function commandLogout(args: ParsedArgs): Promise<void> {
  const client = await clientFor(args);
  await client.logout();
  process.stdout.write("Logged out.\n");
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
  for (const [name, definition] of Object.entries(config.services)) {
    const spec = serviceDeployment(definition, resourceIds);
    const existing = refreshed.services.find((item) => item.environmentId === environment.id && item.name === name);
    const result = existing ? await client.updateService(existing.id, spec) : await client.deployService(environment.id, name, spec);
    await client.waitForOperation(result.operationId);
    process.stdout.write(`Deployed ${name}\n`);
    refreshed = await client.state();
  }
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
  const result = await client.rollback(service.id);
  await client.waitForOperation(result.operationId);
  process.stdout.write(`Rolled back ${name}\n`);
}

async function commandGenerate(args: ParsedArgs): Promise<void> {
  const config = await loadProject(args);
  const output = resolve(process.cwd(), getFlag(args, "out") ?? "knotplane.generated.ts");
  const service = selectConfigService(config, getFlag(args, "service"));
  const resources = config.resources ?? {};
  const lines = [
    "// Generated by knotplane generate. Do not edit.",
    "import { bindings } from \"@knotplane/sdk\";",
    "",
    "export const env = bindings({"
  ];
  for (const [alias, resourceName] of Object.entries(service.bindings ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
    const resource = resourceName ? resources[resourceName] : undefined;
    if (!resource) throw new Error(`Binding ${alias} does not resolve to a resource`);
    lines.push(`  ${JSON.stringify(alias)}: ${JSON.stringify(resource.type)},`);
  }
  lines.push("} as const);");
  await writeFile(output, lines.join("\n") + "\n", { encoding: "utf8", mode: 0o644 });
  process.stdout.write(`Generated ${output}\n`);
}

async function ensureProject(client: ControlClient, state: ProjectState, name: string): Promise<{ id: string; name: string }> {
  return state.projects.find((item) => item.name === name) ?? client.createProject(name);
}

async function ensureEnvironment(client: ControlClient, state: ProjectState, projectId: string, name: string): Promise<{ id: string; projectId: string; name: string }> {
  return state.environments.find((item) => item.projectId === projectId && item.name === name) ?? client.createEnvironment(projectId, name);
}

function serviceDeployment(definition: ProjectDefinition["services"][string], resourceIds: Map<string, string>): ServiceDeployment {
  const bindings = Object.fromEntries(Object.entries(definition.bindings ?? {}).map(([alias, resourceName]) => [alias, resourceIds.get(resourceName) ?? fail(`Unknown resource ${resourceName}`)]));
  const variables = Object.fromEntries(Object.entries(definition.variables ?? {}).map(([name, value]) => [name, resolveEnvironmentReference(value)]));
  return { image: definition.image, git: definition.git, kind: definition.kind, port: definition.port, domains: definition.domains, variables, bindings, limits: definition.limits };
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
  process.stdout.write(`Knotplane CLI\n\nCommands\n  init [--file knotplane.config.json]\n  login [--url URL] [--password-stdin]\n  logout [--url URL]\n  state [--url URL]\n  deploy [config.json|config.ts --trust-ts] [--url URL]\n  logs <service-name> [--project name-or-id] [--environment name-or-id] [--tail 100] [--url URL]\n  rollback <service-name> [--project name-or-id] [--environment name-or-id] [--url URL]\n  generate [config.json|config.ts --trust-ts] [--service name] [--out knotplane.generated.ts]\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    const message = error instanceof KnotplaneApiError || error instanceof Error ? error.message : "Unknown failure";
    process.stderr.write(`knotplane: ${message}\n`);
    process.exitCode = 1;
  });
}
