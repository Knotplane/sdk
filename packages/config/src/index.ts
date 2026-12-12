import type { ProjectDefinition, ResourceDefinition, ServiceDefinition } from "@knotplane/core";

const namePattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/;
const resourceKeyPattern = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const aliasPattern = /^[A-Z][A-Z0-9_]{0,62}$/;
const imagePattern = /^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;
const resourceNamePattern = /^[a-z][a-z0-9-]{0,62}$/;
const serviceNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const domainPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const gitRefPattern = /^(?:[0-9a-f]{7,64}|[A-Za-z0-9][A-Za-z0-9._/-]{0,127})$/;
const gitSubdirectoryPattern = /^(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]{1,160}$/;
const reservedBindingManifest = "KNOTPLANE_BINDINGS";

export function defineProject<
  Resources extends Record<string, ResourceDefinition>,
  Services extends Record<string, ServiceDefinition>
>(project: ProjectDefinition<Resources, Services>): ProjectDefinition<Resources, Services> {
  validateProject(project);
  return project;
}

export function validateProject(value: unknown): asserts value is ProjectDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Knotplane configuration must be an object");
  const project = value as Record<string, unknown>;
  validateName(project.name, "Project name");
  if (project.environment !== undefined) validateName(project.environment, "Environment name");
  if (!project.services || typeof project.services !== "object" || Array.isArray(project.services)) throw new Error("services is required");
  const resources = project.resources ?? {};
  if (!resources || typeof resources !== "object" || Array.isArray(resources)) throw new Error("resources must be an object");
  const normalizedResourceNames = new Set<string>();
  for (const [name, definition] of Object.entries(resources)) {
    if (!resourceKeyPattern.test(name)) throw new Error(`Invalid resource key: ${name}`);
    if (!definition || typeof definition !== "object" || Array.isArray(definition)) throw new Error(`Resource ${name} must be an object`);
    const type = (definition as Record<string, unknown>).type;
    if (type !== "postgresql" && type !== "valkey") throw new Error(`Resource ${name} has an unsupported type`);
    const resourceName = (definition as Record<string, unknown>).name;
    const resolvedName = resourceName ?? defaultResourceName(name);
    if (typeof resolvedName !== "string" || !resourceNamePattern.test(resolvedName)) throw new Error(`Resource ${name} has an invalid platform name`);
    if (normalizedResourceNames.has(resolvedName)) throw new Error(`Resource platform name is duplicated: ${resolvedName}`);
    normalizedResourceNames.add(resolvedName);
  }
  const services = project.services as Record<string, unknown>;
  for (const [name, definition] of Object.entries(services)) {
    validateName(name, "Service name");
    validateService(name, definition, new Set(Object.keys(resources)));
  }
  validateServiceLinks(services);
}

function validateName(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !namePattern.test(value)) throw new Error(`${label} must be 1 to 80 safe characters`);
}

function validateService(name: string, value: unknown, resources: Set<string>): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Service ${name} must be an object`);
  const service = value as Record<string, unknown>;
  const image = service.image;
  const git = service.git;
  if (image !== undefined && (typeof image !== "string" || !imagePattern.test(image))) throw new Error(`Service ${name} has an invalid image`);
  if (git !== undefined) {
    if (!git || typeof git !== "object" || Array.isArray(git)) throw new Error(`Service ${name} git must be an object`);
    const source = git as Record<string, unknown>;
    if (!validGitUrl(source.url)) throw new Error(`Service ${name} has an invalid Git HTTPS URL`);
    if (source.ref !== undefined && (typeof source.ref !== "string" || !gitRefPattern.test(source.ref) || source.ref.includes("..") || source.ref.includes("//"))) throw new Error(`Service ${name} has an invalid Git ref`);
    if (source.subdirectory !== undefined && (typeof source.subdirectory !== "string" || source.subdirectory.startsWith("/") || source.subdirectory.includes("..") || !gitSubdirectoryPattern.test(source.subdirectory))) throw new Error(`Service ${name} has an invalid Git subdirectory`);
  }
  if ((typeof image === "string") === (git !== undefined)) throw new Error(`Service ${name} needs exactly one of image or git`);
  if (service.kind !== undefined && service.kind !== "web" && service.kind !== "bot") throw new Error(`Service ${name} has an invalid kind`);
  const kind = service.kind ?? "bot";
  if (kind === "web") {
    if (!Number.isInteger(service.port) || (service.port as number) < 1 || (service.port as number) > 65535) throw new Error(`Web service ${name} requires a port`);
    if (service.domains !== undefined) {
      if (!Array.isArray(service.domains) || service.domains.length > 20) throw new Error(`Service ${name} domains must contain at most 20 names`);
      const domains = service.domains.map((domain) => typeof domain === "string" ? domain.toLowerCase() : "");
      if (domains.some((domain) => !domainPattern.test(domain)) || new Set(domains).size !== domains.length) throw new Error(`Service ${name} has an invalid domain`);
    }
  } else if (service.port !== undefined || service.domains !== undefined) {
    throw new Error(`Bot service ${name} cannot define port or domains`);
  }
  const bindings = validateResourceBindings(service.bindings, `Service ${name} bindings`, resources);
  const links = validateServiceBindings(service.bindings, `Service ${name} bindings`);
  const variables = validateEnvironmentMap(service.variables, `Service ${name} variables`, undefined, false);
  validatePreDeploy(service.preDeploy, name);
  if (bindings.has(reservedBindingManifest) || variables.has(reservedBindingManifest)) throw new Error(`Service ${name} cannot set ${reservedBindingManifest}`);
  for (const alias of [...bindings, ...links]) if (variables.has(alias)) throw new Error(`Service ${name} cannot reuse ${alias} as both variable and binding`);
  if (service.limits !== undefined) {
    if (!service.limits || typeof service.limits !== "object" || Array.isArray(service.limits)) throw new Error(`Service ${name} limits must be an object`);
    const limits = service.limits as Record<string, unknown>;
    if (Object.keys(limits).some((key) => !["cpu", "memoryMB", "pids"].includes(key))) throw new Error(`Service ${name} has an unknown resource limit`);
    if (limits.cpu !== undefined && (typeof limits.cpu !== "number" || !Number.isFinite(limits.cpu) || limits.cpu <= 0 || limits.cpu > 64)) throw new Error(`Service ${name} has an invalid cpu limit`);
    if (limits.memoryMB !== undefined && (!Number.isInteger(limits.memoryMB) || (limits.memoryMB as number) < 16 || (limits.memoryMB as number) > 1_048_576)) throw new Error(`Service ${name} has an invalid memoryMB limit`);
    if (limits.pids !== undefined && (!Number.isInteger(limits.pids) || (limits.pids as number) < 16 || (limits.pids as number) > 1_000_000)) throw new Error(`Service ${name} has an invalid pids limit`);
  }
}

function validatePreDeploy(value: unknown, serviceName: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 64 || value.some((argument) => typeof argument !== "string")) {
    throw new Error(`Service ${serviceName} preDeploy must be an argv array with at most 64 entries`);
  }
  if (value.length === 0) return;
  let total = 0;
  for (const argument of value) {
    const text = argument as string;
    if (text.length === 0 || text.length > 1_024 || text.includes("\0") || text.includes("\n") || text.includes("\r")) throw new Error(`Service ${serviceName} preDeploy contains an invalid argv value`);
    total += text.length;
  }
  if (!(value[0] as string).trim()) throw new Error(`Service ${serviceName} preDeploy command needs an executable`);
  if (total > 8_192) throw new Error(`Service ${serviceName} preDeploy is too large`);
}

function defaultResourceName(key: string): string { return key.toLowerCase().replaceAll("_", "-"); }

function validGitUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 2_048 || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash && url.pathname.endsWith(".git");
  } catch { return false; }
}

function validateEnvironmentMap(value: unknown, label: string, resources: Set<string> | undefined, binding: boolean): Set<string> {
  if (value === undefined) return new Set();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const entries = Object.entries(value);
  if (entries.length > 100) throw new Error(`${label} has too many entries`);
  const aliases = new Set<string>();
  for (const [alias, item] of entries) {
    if (!aliasPattern.test(alias) || typeof item !== "string" || item.includes("\0") || item.length > 8_192 || (binding && !resources?.has(item))) throw new Error(`${label} contains an invalid entry`);
    aliases.add(alias);
  }
  return aliases;
}

function validateResourceBindings(value: unknown, label: string, resources: Set<string>): Set<string> {
  if (value === undefined) return new Set();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const aliases = new Set<string>();
  for (const [alias, item] of Object.entries(value)) {
    if (!aliasPattern.test(alias) || typeof item !== "string" || !resources.has(item)) {
      if (typeof item === "object" && item !== null && !Array.isArray(item) && Object.keys(item).length === 1 && typeof (item as Record<string, unknown>).service === "string") continue;
      throw new Error(`${label} contains an invalid entry`);
    }
    aliases.add(alias);
  }
  return aliases;
}

function validateServiceBindings(value: unknown, label: string): Set<string> {
  if (value === undefined) return new Set();
  const aliases = new Set<string>();
  for (const [alias, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item !== "object" || !item || Array.isArray(item)) continue;
    const target = item as Record<string, unknown>;
    if (!aliasPattern.test(alias) || Object.keys(target).length !== 1 || typeof target.service !== "string" || !serviceNamePattern.test(target.service)) throw new Error(`${label} contains an invalid service binding`);
    aliases.add(alias);
  }
  return aliases;
}

function validateServiceLinks(services: Record<string, unknown>): void {
  for (const [name, raw] of Object.entries(services)) {
    const service = raw as Record<string, unknown>;
    for (const binding of Object.values(service.bindings ?? {})) {
      if (typeof binding !== "object" || !binding || Array.isArray(binding)) continue;
      const target = (binding as Record<string, unknown>).service;
      if (typeof target !== "string") continue;
      const destination = services[target] as Record<string, unknown> | undefined;
      if (!destination || target === name || destination.kind !== "web") throw new Error(`Service ${name} has an invalid service target: ${target}`);
    }
  }
}
