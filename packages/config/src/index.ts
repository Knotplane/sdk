import type { ProjectDefinition, RPCMethod, RPCSchema, ResourceDefinition, ServiceDefinition } from "@knotplane/core";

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
const reservedRpcManifest = "KNOTPLANE_RPC";
const rpcVersionPattern = /^v[1-9][0-9]{0,5}$/;
const rpcMethodPattern = /^[a-z][A-Za-z0-9_]{0,62}$/;
const rpcReservedMethods = new Set(["then", "constructor", "prototype", "toString", "valueOf", "shard", "route", "broadcast", "withIdempotencyKey"]);
// Keep these RPC wire limits in lockstep with Core's control/rpc-contract.ts.
const rpcFieldPattern = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const rpcSchemaFieldsMax = 100;
const rpcArgumentsMax = 32;
const rpcVersionsMax = 100;
const rpcMethodsMax = 100;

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
    const rawDefinition = definition as Record<string, unknown>;
    if (Object.keys(rawDefinition).some((key) => key !== "type" && key !== "name" && key !== "pool")) throw new Error(`Resource ${name} has an unknown field`);
    const type = rawDefinition.type;
    if (type !== "postgresql" && type !== "valkey" && type !== "mysql" && type !== "mariadb") throw new Error(`Resource ${name} has an unsupported type`);
    if (rawDefinition.pool !== undefined && (type !== "postgresql" || rawDefinition.pool !== "pgbouncer")) throw new Error(`Resource ${name} has an invalid pool`);
    const resourceName = rawDefinition.name;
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
  validateRPCBindings(services);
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
  if (service.kind !== undefined && service.kind !== "web" && service.kind !== "bot" && service.kind !== "job") throw new Error(`Service ${name} has an invalid kind`);
  const kind = service.kind ?? "bot";
  if (kind === "web") {
    if (!Number.isInteger(service.port) || (service.port as number) < 1 || (service.port as number) > 65535) throw new Error(`Web service ${name} requires a port`);
    if (service.domains !== undefined) {
      if (!Array.isArray(service.domains) || service.domains.length > 20) throw new Error(`Service ${name} domains must contain at most 20 names`);
      const domains = service.domains.map((domain) => typeof domain === "string" ? domain.toLowerCase() : "");
      if (domains.some((domain) => !domainPattern.test(domain)) || new Set(domains).size !== domains.length) throw new Error(`Service ${name} has an invalid domain`);
    }
  } else if (service.port !== undefined || service.domains !== undefined) {
    throw new Error(`${kind === "job" ? "Job" : "Bot"} service ${name} cannot define port or domains`);
  }
  const bindings = validateResourceBindings(service.bindings, `Service ${name} bindings`, resources);
  const links = validateServiceBindings(service.bindings, `Service ${name} bindings`);
  const rpcBindings = validateRPCBindingsShape(service.rpcBindings, `Service ${name} RPC bindings`);
  const variables = validateEnvironmentMap(service.variables, `Service ${name} variables`, undefined, false);
  validatePreDeploy(service.preDeploy, name);
  validateCommand(service.command, name, kind === "job");
  if (kind === "job" && (service.preDeploy !== undefined || service.rpc !== undefined || rpcBindings.size > 0 || links.size > 0)) {
    throw new Error(`Job service ${name} cannot define preDeploy, RPC, RPC bindings, or service links`);
  }
  validateRPCContract(name, kind, service.port, service.rpc);
  if (bindings.has(reservedBindingManifest) || variables.has(reservedBindingManifest)) throw new Error(`Service ${name} cannot set ${reservedBindingManifest}`);
  if (bindings.has(reservedRpcManifest) || links.has(reservedRpcManifest) || rpcBindings.has(reservedRpcManifest) || variables.has(reservedRpcManifest)) throw new Error(`Service ${name} cannot set ${reservedRpcManifest}`);
  for (const alias of [...bindings, ...links, ...rpcBindings]) if (variables.has(alias)) throw new Error(`Service ${name} cannot reuse ${alias} as both variable and binding`);
  for (const alias of rpcBindings) if (bindings.has(alias) || links.has(alias)) throw new Error(`Service ${name} cannot reuse ${alias} as both HTTP and RPC binding`);
  if (service.limits !== undefined) {
    if (!service.limits || typeof service.limits !== "object" || Array.isArray(service.limits)) throw new Error(`Service ${name} limits must be an object`);
    const limits = service.limits as Record<string, unknown>;
    if (Object.keys(limits).some((key) => !["cpu", "memoryMB", "pids"].includes(key))) throw new Error(`Service ${name} has an unknown resource limit`);
    if (limits.cpu !== undefined && (typeof limits.cpu !== "number" || !Number.isFinite(limits.cpu) || limits.cpu <= 0 || limits.cpu > 64)) throw new Error(`Service ${name} has an invalid cpu limit`);
    if (limits.memoryMB !== undefined && (!Number.isInteger(limits.memoryMB) || (limits.memoryMB as number) < 16 || (limits.memoryMB as number) > 1_048_576)) throw new Error(`Service ${name} has an invalid memoryMB limit`);
    if (limits.pids !== undefined && (!Number.isInteger(limits.pids) || (limits.pids as number) < 16 || (limits.pids as number) > 1_000_000)) throw new Error(`Service ${name} has an invalid pids limit`);
  }
  if (service.volumes !== undefined) {
    if (!Array.isArray(service.volumes) || service.volumes.length > 16) throw new Error(`Service ${name} volumes must contain at most 16 mounts`);
    const names = new Set<string>(), paths = new Set<string>();
    for (const volume of service.volumes) {
      if (!volume || typeof volume !== "object" || Array.isArray(volume)) throw new Error(`Service ${name} has an invalid volume`);
      const item = volume as Record<string, unknown>;
      if (Object.keys(item).some((key) => key !== "name" && key !== "mountPath" && key !== "readOnly") || typeof item.name !== "string" || !resourceNamePattern.test(item.name) || typeof item.mountPath !== "string" || !/^\/(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]{1,240}$/.test(item.mountPath) || item.mountPath === "/" || item.mountPath.includes("//") || (item.readOnly !== undefined && typeof item.readOnly !== "boolean")) throw new Error(`Service ${name} has an invalid volume`);
      if (names.has(item.name) || paths.has(item.mountPath)) throw new Error(`Service ${name} has duplicate volume mounts`);
      names.add(item.name); paths.add(item.mountPath);
    }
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

function validateCommand(value: unknown, serviceName: string, required: boolean): void {
  if (value === undefined) {
    if (required) throw new Error(`Job service ${serviceName} requires a command argv`);
    return;
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > 64 || value.some((argument) => typeof argument !== "string")) {
    throw new Error(`Service ${serviceName} command must be a non-empty argv array with at most 64 entries`);
  }
  let total = 0;
  for (const argument of value) {
    const text = argument as string;
    if (text.length === 0 || text.length > 1_024 || text.includes("\0") || text.includes("\n") || text.includes("\r")) throw new Error(`Service ${serviceName} command contains an invalid argv value`);
    total += text.length;
  }
  if (!(value[0] as string).trim()) throw new Error(`Service ${serviceName} command needs an executable`);
  if (total > 8_192) throw new Error(`Service ${serviceName} command is too large`);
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

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: string[], label: string, required: string[] = []): void {
  if (Object.keys(value).some((key) => !allowed.includes(key)) || required.some((key) => !(key in value))) throw new Error(`${label} has an unknown or missing field`);
}

function validateRPCSchema(value: unknown, label: string, depth = 0): asserts value is RPCSchema {
  if (depth > 12) throw new Error(`${label} is nested too deeply`);
  if (value === "string" || value === "number" || value === "boolean" || value === "null") return;
  const schema = object(value, label);
  const keys = Object.keys(schema);
  if (keys.length !== 1 || !["object", "array", "nullable"].includes(keys[0] ?? "")) throw new Error(`${label} is invalid`);
  if ("object" in schema) {
    const fields = object(schema.object, `${label}.object`);
    if (Object.keys(fields).length > rpcSchemaFieldsMax) throw new Error(`${label}.object is invalid`);
    for (const [name, nested] of Object.entries(fields)) {
      if (!rpcFieldPattern.test(name)) throw new Error(`${label}.object is invalid`);
      validateRPCSchema(nested, `${label}.${name}`, depth + 1);
    }
    return;
  }
  validateRPCSchema(schema.array ?? schema.nullable, label, depth + 1);
}

function validateRPCMethod(value: unknown, label: string): asserts value is RPCMethod {
  const method = object(value, label);
  exactKeys(method, ["input", "output", "timeoutMs", "maxConcurrent", "mutation", "idempotency", "routing"], label, ["input", "output"]);
  if (!Array.isArray(method.input) || method.input.length > rpcArgumentsMax) throw new Error(`${label}.input is invalid`);
  method.input.forEach((schema, index) => validateRPCSchema(schema, `${label}.input[${index}]`));
  validateRPCSchema(method.output, `${label}.output`);
  if (method.timeoutMs !== undefined && (!Number.isInteger(method.timeoutMs) || (method.timeoutMs as number) < 10 || (method.timeoutMs as number) > 30_000)) throw new Error(`${label}.timeoutMs is invalid`);
  if (method.maxConcurrent !== undefined && (!Number.isInteger(method.maxConcurrent) || (method.maxConcurrent as number) < 1 || (method.maxConcurrent as number) > 100)) throw new Error(`${label}.maxConcurrent is invalid`);
  if (method.mutation !== undefined && typeof method.mutation !== "boolean") throw new Error(`${label}.mutation is invalid`);
  if (method.idempotency !== undefined && method.idempotency !== "required") throw new Error(`${label}.idempotency is invalid`);
  if (method.routing !== undefined && (!Array.isArray(method.routing) || method.routing.length < 1 || method.routing.length > 3 || new Set(method.routing).size !== method.routing.length || method.routing.some((route) => route !== "shard" && route !== "route" && route !== "broadcast"))) throw new Error(`${label}.routing is invalid`);
  if (method.mutation === true && (method.idempotency !== "required" || method.routing?.includes("broadcast"))) throw new Error(`${label} mutation requires idempotency and cannot broadcast`);
}

function validateRPCContract(serviceName: string, kind: unknown, webPort: unknown, value: unknown): void {
  if (value === undefined) return;
  if (!serviceNamePattern.test(serviceName)) throw new Error(`RPC service ${serviceName} needs a DNS-safe service name`);
  const contract = object(value, `Service ${serviceName} RPC contract`);
  exactKeys(contract, ["port", "versions"], `Service ${serviceName} RPC contract`, ["port", "versions"]);
  if (!Number.isInteger(contract.port) || (contract.port as number) < 1024 || (contract.port as number) > 65_535 || (kind === "web" && contract.port === webPort)) throw new Error(`Service ${serviceName} has an invalid RPC port`);
  const versions = object(contract.versions, `Service ${serviceName} RPC versions`);
  const versionEntries = Object.entries(versions);
  if (versionEntries.length < 1 || versionEntries.length > rpcVersionsMax) throw new Error(`Service ${serviceName} RPC versions are invalid`);
  for (const [version, rawMethods] of versionEntries) {
    if (!rpcVersionPattern.test(version)) throw new Error(`Service ${serviceName} has an invalid RPC version`);
    const methods = object(rawMethods, `Service ${serviceName} RPC ${version}`);
    const entries = Object.entries(methods);
    if (entries.length < 1 || entries.length > rpcMethodsMax) throw new Error(`Service ${serviceName} RPC methods are invalid`);
    for (const [method, definition] of entries) {
      if (!rpcMethodPattern.test(method) || rpcReservedMethods.has(method)) throw new Error(`Service ${serviceName} has an invalid RPC method`);
      validateRPCMethod(definition, `Service ${serviceName} RPC ${version}.${method}`);
    }
  }
}

function validateRPCBindingsShape(value: unknown, label: string): Set<string> {
  if (value === undefined) return new Set();
  const bindings = object(value, label); const entries = Object.entries(bindings);
  if (entries.length > 100) throw new Error(`${label} has too many entries`);
  const aliases = new Set<string>();
  for (const [alias, raw] of entries) {
    if (!aliasPattern.test(alias)) throw new Error(`${label} contains an invalid alias`);
    const binding = object(raw, `${label}.${alias}`);
    exactKeys(binding, ["service", "version", "methods"], `${label}.${alias}`, ["service", "version", "methods"]);
    if (typeof binding.service !== "string" || !serviceNamePattern.test(binding.service) || typeof binding.version !== "string" || !rpcVersionPattern.test(binding.version) || !Array.isArray(binding.methods) || binding.methods.length < 1 || binding.methods.length > rpcMethodsMax || new Set(binding.methods).size !== binding.methods.length || binding.methods.some((method) => typeof method !== "string" || !rpcMethodPattern.test(method) || rpcReservedMethods.has(method))) throw new Error(`${label}.${alias} is invalid`);
    aliases.add(alias);
  }
  return aliases;
}

function validateRPCBindings(services: Record<string, unknown>): void {
  for (const [caller, raw] of Object.entries(services)) {
    const bindings = (raw as Record<string, unknown>).rpcBindings;
    if (bindings === undefined) continue;
    if (Object.keys(object(bindings, `Service ${caller} RPC bindings`)).length > 0 && !serviceNamePattern.test(caller)) throw new Error(`Service ${caller} RPC bindings need a DNS-safe service name`);
    for (const [alias, rawBinding] of Object.entries(object(bindings, `Service ${caller} RPC bindings`))) {
      const binding = rawBinding as Record<string, unknown>;
      const targetName = binding.service as string;
      const target = services[targetName] as Record<string, unknown> | undefined;
      if (!target || !target.rpc) throw new Error(`Service ${caller} RPC binding ${alias} has an invalid target`);
      const versions = (target.rpc as { versions?: unknown }).versions;
      const methods = versions && typeof versions === "object" && !Array.isArray(versions) ? (versions as Record<string, unknown>)[binding.version as string] : undefined;
      if (!methods || typeof methods !== "object" || Array.isArray(methods) || (binding.methods as unknown[]).some((method) => !(method as string in methods))) throw new Error(`Service ${caller} RPC binding ${alias} names an unavailable contract method`);
    }
  }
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
