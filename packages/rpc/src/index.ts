import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export * from "./routing.js";
export * from "./discord.js";

/** The JSON-safe schema language accepted in service.rpc and rpcBindings. */
export type Schema = "string" | "number" | "boolean" | "null"
  | { object: Record<string, Schema> }
  | { array: Schema }
  | { nullable: Schema };

export type Method = {
  input: readonly Schema[];
  output: Schema;
  timeoutMs?: number;
  maxConcurrent?: number;
  mutation?: boolean;
  idempotency?: "required";
  routing?: readonly ("shard" | "route" | "broadcast")[];
};
export type RPCContract = Record<string, Method>;
export type RPCBinding<Methods extends RPCContract = RPCContract> = {
  service: string;
  version: string;
  methods: Methods;
};
export type InferSchema<T extends Schema, Depth extends readonly 1[] = []> = Depth["length"] extends 12 ? unknown
  : T extends "string" ? string : T extends "number" ? number : T extends "boolean" ? boolean : T extends "null" ? null
    : T extends { object: infer Shape extends Record<string, Schema> } ? { [Key in keyof Shape]: InferSchema<Shape[Key], [...Depth, 1]> }
      : T extends { array: infer Item extends Schema } ? InferSchema<Item, [...Depth, 1]>[]
        : T extends { nullable: infer Item extends Schema } ? InferSchema<Item, [...Depth, 1]> | null : never;
type InferArgs<Items extends readonly Schema[], Depth extends readonly 1[] = []> = Depth["length"] extends 16 ? unknown[]
  : Items extends readonly [] ? [] : Items extends readonly [infer Head extends Schema, ...infer Tail extends readonly Schema[]] ? [InferSchema<Head>, ...InferArgs<Tail, [...Depth, 1]>] : Array<InferSchema<Items[number]>>;
type MethodArgs<T extends Method> = InferArgs<T["input"]>;
type CallableArgs<T extends Method> = MethodArgs<T> extends infer Args extends readonly unknown[] ? Args : never;
type MethodOutput<T extends Method> = InferSchema<T["output"]>;
type PublicMethodNames<C extends RPCContract> = Exclude<keyof C & string, ReservedMethodName>;
type ReservedMethodName = "then" | "constructor" | "prototype" | "toString" | "valueOf" | "shard" | "route" | "broadcast" | "withIdempotencyKey";
type RoutedNames<C extends RPCContract, Mode extends "shard" | "route" | "broadcast"> = { [Key in PublicMethodNames<C>]: C[Key] extends { routing: readonly (infer Modes)[] } ? Mode extends Modes ? Key : never : never }[PublicMethodNames<C>];
type DirectNames<C extends RPCContract, IncludeMutating extends boolean> = { [Key in PublicMethodNames<C>]: IncludeMutating extends true ? Key : C[Key] extends { mutation: true } ? never : Key }[PublicMethodNames<C>];
export type RPCHandlers<C> = { [Key in keyof C]: C[Key] extends Method ? (...args: CallableArgs<C[Key]>) => unknown : never };
export type BroadcastResult<T> =
  | { outcome: "ok"; partial: false; results: T[] }
  | { outcome: "partial"; partial: true; results: T[]; unavailable: number };
type RPCMethods<C extends RPCContract, IncludeMutating extends boolean> = { [Key in DirectNames<C, IncludeMutating>]: (...args: CallableArgs<C[Key]>) => Promise<MethodOutput<C[Key]>> };
type RoutedClient<C extends RPCContract, Mode extends "shard" | "route"> = { [Key in RoutedNames<C, Mode>]: (...args: CallableArgs<C[Key]>) => Promise<MethodOutput<C[Key]>> };
type BroadcastClient<C extends RPCContract> = { [Key in RoutedNames<C, "broadcast">]: (...args: CallableArgs<C[Key]>) => Promise<BroadcastResult<MethodOutput<C[Key]>>> };
type RPCClientControls<C extends RPCContract> = {
  shard(shard: number): RoutedClient<C, "shard">;
  route(partitionKey: string): RoutedClient<C, "route">;
  broadcast(): BroadcastClient<C>;
  withIdempotencyKey(key: string): RPCClientWithKey<C>;
};
export type RPCClient<C extends RPCContract> = RPCMethods<C, false> & RPCClientControls<C>;
export type RPCClientWithKey<C extends RPCContract> = RPCMethods<C, true> & RPCClientControls<C>;

export class RPCError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 500) { super(message); this.name = "RPCError"; this.code = code; this.status = status; }
}

export type RPCRequestTransport = (request: { url: URL; headers: Record<string, string>; body: string; timeoutMs: number }) => Promise<{ status: number; body: string }>;
export type RPCClientOptions = { transport?: RPCRequestTransport };
export type RPCRoute = { kind: "shard" | "route" | "broadcast"; shard?: number; partitionKey?: string };
type BindingRuntime = RPCBinding & { port: number; keys: Record<string, string> };
type ProviderRuntime = { port: number; versions: Record<string, RPCContract>; grants: Array<{ caller: string; alias: string; version: string; method: string; key: string }>; auditKey: string };
type RuntimeEnvironment = { environmentId: string; service: string; provider?: ProviderRuntime; bindings: Record<string, BindingRuntime> };

/** Preserve the literal handler object while keeping the provider code free of transport concerns. */
export function defineRPC<const Handlers extends Record<string, (...args: never[]) => unknown>>(handlers: Handlers): Handlers { return handlers; }

/** Creates a typed client backed only by the injected short-lived binding key. */
export function rpcClient<const C extends RPCContract>(alias: string, binding: RPCBinding<C>, options: RPCClientOptions = {}): RPCClient<C> {
  const name = checkAlias(alias); const config = parseRuntimeEnvironment().bindings[name];
  if (!config || config.service !== binding.service || config.version !== binding.version) throw new RPCError("unavailable", "RPC binding is unavailable", 503);
  const methods = parseContract(binding.methods);
  for (const method of Object.keys(methods)) {
    if (!config.methods[method] || !config.keys[method]) throw new RPCError("denied", "RPC binding method is unavailable", 403);
    if (canonicalMethod(methods[method]!) !== canonicalMethod(config.methods[method]!)) throw new RPCError("invalid_input", "RPC binding contract does not match its generated client", 500);
  }
  const invoke = (route: RPCRoute | undefined, idempotencyKey: string | undefined) => async (method: string, args: unknown[]): Promise<unknown> => {
    const definition = methods[method]; if (!definition) throw new RPCError("denied", "RPC method is unavailable", 403);
    if (args.length !== definition.input.length || !args.every((arg, index) => validateSchema(arg, definition.input[index]!))) throw new RPCError("invalid_input", "RPC input does not match the declared schema", 400);
    if (definition.mutation && definition.idempotency !== "required") throw new RPCError("denied", "Mutating RPC methods require idempotency", 403);
    if (definition.mutation && !idempotencyKey) throw new RPCError("invalid_input", "Mutating RPC calls require an idempotency key", 400);
    if (route && !definition.routing?.includes(route.kind)) throw new RPCError("denied", "RPC routing mode is not declared for this method", 403);
    const env = parseRuntimeEnvironment(); const key = config.keys[method]!; const nonce = randomBytes(18).toString("base64url");
    const expiresAt = Date.now() + Math.min(definition.timeoutMs ?? 5_000, 15_000);
    const body = JSON.stringify({ args, ...(route ? { route } : {}), ...(idempotencyKey ? { idempotencyKey } : {}) });
    const headers = signedHeaders({ environmentId: env.environmentId, caller: env.service, target: config.service, alias: name, version: config.version, method, nonce, expiresAt, body, key });
    const url = internalEndpoint(config.service, config.port, config.version, method);
    let response: { status: number; body: string };
    try { response = await (options.transport ?? nodeTransport)({ url, headers, body, timeoutMs: definition.timeoutMs ?? 5_000 }); }
    catch { throw new RPCError("unavailable", "RPC target is unavailable", 503); }
    const payload = safeJson(response.body);
    if (response.status < 200 || response.status >= 300) {
      const error = isRecord(payload) && isRecord(payload.error) ? payload.error : {};
      throw new RPCError(typeof error.code === "string" ? error.code : "error", typeof error.message === "string" ? error.message : "RPC request failed", response.status);
    }
    const value = isRecord(payload) ? payload.result : undefined;
    if (route?.kind === "broadcast") {
      if (!isBroadcastResult(value, definition.output)) throw new RPCError("invalid_output", "RPC broadcast response does not match the declared schema", 502);
      return value;
    }
    if (!validateSchema(value, definition.output)) throw new RPCError("invalid_output", "RPC output does not match the declared schema", 502);
    return value;
  };
  const build = (route?: RPCRoute, idempotencyKey?: string): Record<string, unknown> => {
    const client: Record<string, unknown> = Object.create(null);
    for (const method of Object.keys(methods)) client[method] = (...args: unknown[]) => invoke(route, idempotencyKey)(method, args);
    client.shard = (shard: number) => { if (!Number.isInteger(shard) || shard < 0 || shard > 65_535) throw new RPCError("invalid_input", "RPC shard is invalid", 400); return build({ kind: "shard", shard }, idempotencyKey); };
    client.route = (partitionKey: string) => { if (!/^[A-Za-z0-9:_-]{1,160}$/.test(partitionKey)) throw new RPCError("invalid_input", "RPC route key is invalid", 400); return build({ kind: "route", partitionKey }, idempotencyKey); };
    client.broadcast = () => build({ kind: "broadcast" }, idempotencyKey);
    client.withIdempotencyKey = (key: string) => { if (!/^[A-Za-z0-9:_-]{1,160}$/.test(key)) throw new RPCError("invalid_input", "RPC idempotency key is invalid", 400); return build(route, key); };
    return client;
  };
  return build() as RPCClient<C>;
}

export type RPCRouter = (request: { method: string; args: readonly unknown[]; route: RPCRoute; timeoutMs: number }) => Promise<unknown>;
export type ServeRPCOptions = { version?: string; host?: string; router?: RPCRouter };
type HandlerMap = Record<string, (...args: unknown[]) => unknown>;
const idempotencyTtlMs = 5 * 60_000;
const maximumIdempotencyKeys = 10_000;

/** Starts the private HTTP receiver. It accepts only signed, contract-declared RPC requests. */
export async function serveRPC(handlers: HandlerMap | Record<string, HandlerMap>, options: ServeRPCOptions = {}): Promise<Server> {
  const runtime = parseRuntimeEnvironment();
  const provider = runtime.provider;
  if (!provider) throw new RPCError("unavailable", "This service has no RPC provider configuration", 503);
  if (options.version !== undefined && !provider.versions[options.version]) throw new RPCError("invalid_input", "RPC version is not configured", 400);
  const active = new Map<string, number>();
  const nonces = new Map<string, number>();
  const idempotency = new Map<string, number>();
  const server = createServer((request, response) => void receiveRPC(request, response, runtime, provider, handlers, active, nonces, idempotency, options.router));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(provider.port, options.host ?? "0.0.0.0", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

async function receiveRPC(request: IncomingMessage, response: ServerResponse, runtime: RuntimeEnvironment, provider: ProviderRuntime, allHandlers: HandlerMap | Record<string, HandlerMap>, active: Map<string, number>, nonces: Map<string, number>, idempotency: Map<string, number>, router?: RPCRouter): Promise<void> {
  const startedAt = Date.now(); let audit: { caller: string; target: string; version: string; method: string; outcome: AuditOutcome } | undefined;
  const finish = (status: number, code: string, message: string, result?: unknown) => {
    if (audit) emitAudit(provider.auditKey, runtime.environmentId, { ...audit, outcome: code as AuditOutcome, durationMs: Date.now() - startedAt });
    response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); response.end(JSON.stringify(result === undefined ? { error: { code, message } } : { result }));
  };
  try {
    if (request.method !== "POST") return finish(405, "denied", "RPC requires POST");
    const match = request.url?.match(/^\/_knotplane\/rpc\/(v[1-9][0-9]{0,5})\/([a-z][A-Za-z0-9_]{0,62})$/); if (!match) return finish(404, "denied", "RPC endpoint is unavailable");
    const [version, method] = [match[1]!, match[2]!]; const headers = request.headers;
    const environmentId = header(headers, "x-knotplane-rpc-environment"); const caller = header(headers, "x-knotplane-rpc-caller"); const target = header(headers, "x-knotplane-rpc-target"); const alias = header(headers, "x-knotplane-rpc-alias");
    const nonce = header(headers, "x-knotplane-rpc-nonce"); const expiresText = header(headers, "x-knotplane-rpc-expires-at"); const signature = header(headers, "x-knotplane-rpc-signature");
    audit = { caller: "unknown", target: runtime.service, version, method, outcome: "denied" };
    if (environmentId !== runtime.environmentId || target !== runtime.service || !validService(caller) || !validAlias(alias)) return finish(403, "denied", "RPC target is unavailable");
    const expiresAt = Number(expiresText); if (!Number.isSafeInteger(expiresAt) || expiresAt < Date.now() || expiresAt > Date.now() + 30_000 || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return finish(401, "denied", "RPC request has expired");
    const contract = provider.versions[version]; const definition = contract?.[method]; if (!definition) return finish(404, "denied", "RPC method is unavailable");
    const body = await readBody(request); const grant = provider.grants.find((entry) => entry.caller === caller && entry.alias === alias && entry.version === version && entry.method === method);
    // readBody yields; expire and claim the nonce only after it returns, with
    // no await between this check and the map insertion.
    for (const [value, until] of nonces) if (until < Date.now()) nonces.delete(value);
    if (!Number.isSafeInteger(expiresAt) || expiresAt < Date.now() || nonces.has(nonce)) return finish(401, "denied", "RPC request has expired or was already used");
    if (!grant || !sameSecret(signature, signatureFor({ environmentId, caller, target, alias, version, method, nonce, expiresAt, body, key: grant.key }))) return finish(403, "denied", "RPC authorization is invalid");
    nonces.set(nonce, expiresAt);
    audit = { caller, target: runtime.service, version, method, outcome: "denied" };
    const input = safeJson(body); if (!isRecord(input) || !Array.isArray(input.args) || input.args.length !== definition.input.length || !input.args.every((value, index) => validateSchema(value, definition.input[index]!))) return finish(400, "invalid_input", "RPC input does not match the declared schema");
    if (definition.mutation && (definition.idempotency !== "required" || typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9:_-]{1,160}$/.test(input.idempotencyKey))) return finish(400, "invalid_input", "Mutating RPC calls require an idempotency key");
    const route = input.route;
    if (route !== undefined && !validRoute(route, definition))
      return finish(403, "denied", "RPC routing mode is not declared for this method");
    // A route changes the intended execution target. Never run a local handler
    // as a fallback: doing so could update the wrong shard or partition.
    if (route !== undefined && !router)
      return finish(503, "unavailable", "RPC routing adapter is unavailable");
    const key = `${version}:${method}`; const limit = definition.maxConcurrent ?? 8; if ((active.get(key) ?? 0) >= limit) return finish(429, "saturated", "RPC method is saturated");
    for (const [value, until] of idempotency) if (until < Date.now()) idempotency.delete(value);
    if (definition.mutation) {
      const idempotencyKey = `${caller}:${version}:${method}:${String(input.idempotencyKey)}`;
      if (idempotency.has(idempotencyKey)) return finish(409, "denied", "RPC idempotency key was already used");
      if (idempotency.size >= maximumIdempotencyKeys) return finish(429, "saturated", "RPC idempotency capacity is saturated");
      idempotency.set(idempotencyKey, Date.now() + idempotencyTtlMs);
    }
    active.set(key, (active.get(key) ?? 0) + 1);
    const handler = selectHandler(allHandlers, version, method);
    if (!handler && route === undefined) {
      active.set(key, (active.get(key) ?? 1) - 1);
      return finish(503, "unavailable", "RPC handler is unavailable");
    }
    const args = input.args as unknown[];
    const work = Promise.resolve().then(() => route !== undefined && router ? router({ method, args, route: route as RPCRoute, timeoutMs: definition.timeoutMs ?? 5_000 }) : handler!(...args)).then((value) => ({ ok: true as const, value }), () => ({ ok: false as const }));
    void work.then(() => active.set(key, Math.max(0, (active.get(key) ?? 1) - 1)));
    const completed = await waitFor(work, definition.timeoutMs ?? 5_000);
    if (completed === "timeout") return finish(504, "timeout", "RPC method timed out");
    if (!completed.ok) return finish(500, "error", "RPC handler failed");
    if (route && isRecord(route) && route.kind === "broadcast") {
      if (!isBroadcastResult(completed.value, definition.output)) return finish(502, "invalid_output", "RPC broadcast output does not match the declared schema");
      return finish(200, completed.value.outcome, "", completed.value);
    }
    if (!validateSchema(completed.value, definition.output)) return finish(502, "invalid_output", "RPC output does not match the declared schema");
    return finish(200, "ok", "", completed.value);
  } catch { return finish(500, "error", "RPC receiver failed"); }
}

type AuditOutcome = "ok" | "denied" | "invalid_input" | "invalid_output" | "timeout" | "saturated" | "unavailable" | "error" | "partial";
function emitAudit(auditKey: string, environmentId: string, value: { caller: string; target: string; version: string; method: string; outcome: AuditOutcome; durationMs: number }): void {
  const payload = Buffer.from(JSON.stringify({ id: randomUUID(), at: Date.now(), environmentId, ...value })).toString("base64url");
  const signature = createHmac("sha256", Buffer.from(auditKey, "base64url")).update(payload).digest("base64url");
  console.info(`KNOTPLANE_RPC_AUDIT ${payload}.${signature}`);
}

function parseRuntimeEnvironment(): RuntimeEnvironment {
  const raw = process.env.KNOTPLANE_RPC; if (!raw) throw new RPCError("unavailable", "KNOTPLANE_RPC is not configured", 503);
  const value = safeJson(raw); if (!isRecord(value) || !only(value, ["environmentId", "service", "provider", "bindings"]) || typeof value.environmentId !== "string" || !validService(value.service) || !isRecord(value.bindings)) throw new RPCError("invalid_input", "KNOTPLANE_RPC is invalid", 500);
  const bindings: Record<string, BindingRuntime> = Object.create(null);
  if (Object.keys(value.bindings).length > 100) throw new RPCError("invalid_input", "KNOTPLANE_RPC bindings are invalid", 500);
  for (const [alias, rawBinding] of Object.entries(value.bindings)) {
    if (!validAlias(alias) || !isRecord(rawBinding) || !only(rawBinding, ["service", "version", "port", "methods", "keys"]) || !validService(rawBinding.service) || !validVersion(rawBinding.version) || !validPort(rawBinding.port) || !isRecord(rawBinding.methods) || !isRecord(rawBinding.keys)) throw new RPCError("invalid_input", "KNOTPLANE_RPC binding is invalid", 500);
    const methods = parseContract(rawBinding.methods); const keys: Record<string, string> = Object.create(null);
    for (const method of Object.keys(methods)) { const key = rawBinding.keys[method]; if (typeof key !== "string" || !validKey(key)) throw new RPCError("invalid_input", "KNOTPLANE_RPC binding key is invalid", 500); keys[method] = key; }
    if (Object.keys(rawBinding.keys).some((method) => !methods[method])) throw new RPCError("invalid_input", "KNOTPLANE_RPC binding key is invalid", 500);
    bindings[alias] = { service: rawBinding.service, version: rawBinding.version, port: rawBinding.port, methods, keys };
  }
  let provider: ProviderRuntime | undefined;
  if (value.provider !== undefined) {
    const rawProvider = value.provider; if (!isRecord(rawProvider) || !only(rawProvider, ["port", "versions", "grants", "auditKey"]) || !validPort(rawProvider.port) || !isRecord(rawProvider.versions) || !Array.isArray(rawProvider.grants) || typeof rawProvider.auditKey !== "string" || !validKey(rawProvider.auditKey)) throw new RPCError("invalid_input", "KNOTPLANE_RPC provider is invalid", 500);
    const versionEntries = Object.entries(rawProvider.versions);
    if (versionEntries.length < 1 || versionEntries.length > 100) throw new RPCError("invalid_input", "KNOTPLANE_RPC versions are invalid", 500);
    const versions: Record<string, RPCContract> = Object.create(null); for (const [version, contract] of versionEntries) { if (!validVersion(version) || !isRecord(contract)) throw new RPCError("invalid_input", "KNOTPLANE_RPC version is invalid", 500); versions[version] = parseContract(contract); }
    const grants = rawProvider.grants.map((grant) => { if (!isRecord(grant) || !only(grant, ["caller", "alias", "version", "method", "key"]) || !validService(grant.caller) || !validAlias(grant.alias) || !validVersion(grant.version) || !validMethod(grant.method) || typeof grant.key !== "string" || !validKey(grant.key)) throw new RPCError("invalid_input", "KNOTPLANE_RPC grant is invalid", 500); return { caller: grant.caller, alias: grant.alias, version: grant.version, method: grant.method, key: grant.key }; });
    provider = { port: rawProvider.port, versions, grants, auditKey: rawProvider.auditKey };
  }
  return { environmentId: value.environmentId, service: value.service, ...(provider ? { provider } : {}), bindings };
}

function parseContract(value: unknown): RPCContract {
  if (!isRecord(value)) throw new RPCError("invalid_input", "RPC contract is invalid", 500);
  const entries = Object.entries(value);
  if (entries.length < 1 || entries.length > 100) throw new RPCError("invalid_input", "RPC contract is invalid", 500);
  const result: RPCContract = Object.create(null);
  for (const [name, rawMethod] of entries) {
    if (!validMethod(name) || !isRecord(rawMethod) || !only(rawMethod, ["input", "output", "timeoutMs", "maxConcurrent", "mutation", "idempotency", "routing"]) || !Array.isArray(rawMethod.input) || rawMethod.input.length > 32 || !rawMethod.input.every((schema) => validSchema(schema)) || !validSchema(rawMethod.output) || (rawMethod.timeoutMs !== undefined && (!Number.isInteger(rawMethod.timeoutMs) || Number(rawMethod.timeoutMs) < 10 || Number(rawMethod.timeoutMs) > 30_000)) || (rawMethod.maxConcurrent !== undefined && (!Number.isInteger(rawMethod.maxConcurrent) || Number(rawMethod.maxConcurrent) < 1 || Number(rawMethod.maxConcurrent) > 100)) || (rawMethod.mutation !== undefined && typeof rawMethod.mutation !== "boolean") || (rawMethod.idempotency !== undefined && rawMethod.idempotency !== "required") || (rawMethod.routing !== undefined && (!Array.isArray(rawMethod.routing) || rawMethod.routing.length < 1 || rawMethod.routing.length > 3 || rawMethod.routing.some((mode) => mode !== "shard" && mode !== "route" && mode !== "broadcast") || new Set(rawMethod.routing).size !== rawMethod.routing.length)) || (rawMethod.mutation === true && rawMethod.idempotency !== "required") || (rawMethod.mutation === true && Array.isArray(rawMethod.routing) && rawMethod.routing.includes("broadcast"))) throw new RPCError("invalid_input", "RPC method contract is invalid", 500);
    const input = rawMethod.input as Schema[]; const output = rawMethod.output as Schema;
    const timeoutMs = rawMethod.timeoutMs as number | undefined; const maxConcurrent = rawMethod.maxConcurrent as number | undefined;
    result[name] = { input, output, ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(maxConcurrent === undefined ? {} : { maxConcurrent }), ...(rawMethod.mutation === undefined ? {} : { mutation: rawMethod.mutation as boolean }), ...(rawMethod.idempotency === undefined ? {} : { idempotency: "required" as const }), ...(rawMethod.routing === undefined ? {} : { routing: rawMethod.routing as Array<"shard" | "route" | "broadcast"> }) };
  }
  return result;
}

/** Compare generated and injected contracts after applying wire defaults and
 * sorting object-schema keys; callers never send a mismatched declaration. */
function canonicalMethod(method: Method): string {
  return JSON.stringify({
    input: method.input.map(canonicalSchema), output: canonicalSchema(method.output),
    timeoutMs: method.timeoutMs ?? 5_000, maxConcurrent: method.maxConcurrent ?? 8,
    mutation: method.mutation ?? false, idempotency: method.idempotency ?? null,
    routing: [...(method.routing ?? [])].sort(),
  });
}
function canonicalSchema(schema: Schema): unknown {
  if (typeof schema === "string") return schema;
  if ("array" in schema) return { array: canonicalSchema(schema.array) };
  if ("nullable" in schema) return { nullable: canonicalSchema(schema.nullable) };
  return { object: Object.fromEntries(Object.keys(schema.object).sort().map((key) => [key, canonicalSchema(schema.object[key]!)])) };
}

/** Mirrors Core's control/rpc-contract.ts schema grammar and bounds. */
function validSchema(value: unknown, depth = 0): value is Schema {
  if (depth > 12) return false;
  if (value === "string" || value === "number" || value === "boolean" || value === "null") return true;
  if (!isRecord(value)) return false;
  if (only(value, ["object"]) && isRecord(value.object)) {
    const fields = Object.entries(value.object);
    return fields.length <= 100 && fields.every(([name, child]) => /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(name) && validSchema(child, depth + 1));
  }
  return (only(value, ["array"]) && validSchema(value.array, depth + 1)) || (only(value, ["nullable"]) && validSchema(value.nullable, depth + 1));
}
function validateSchema(value: unknown, schema: Schema): boolean { if (schema === "string") return typeof value === "string"; if (schema === "number") return typeof value === "number" && Number.isFinite(value); if (schema === "boolean") return typeof value === "boolean"; if (schema === "null") return value === null; if ("nullable" in schema) return value === null || validateSchema(value, schema.nullable); if ("array" in schema) return Array.isArray(value) && value.every((item) => validateSchema(item, schema.array)); return isRecord(value) && Object.keys(value).length === Object.keys(schema.object).length && Object.entries(schema.object).every(([key, child]) => Object.hasOwn(value, key) && validateSchema(value[key], child)); }
function validRoute(value: unknown, definition: Method): boolean { if (!isRecord(value) || !only(value, ["kind", "shard", "partitionKey"]) || (value.kind !== "shard" && value.kind !== "route" && value.kind !== "broadcast") || !definition.routing?.includes(value.kind)) return false; return value.kind === "shard" ? Number.isInteger(value.shard) && Number(value.shard) >= 0 && Number(value.shard) <= 65_535 : value.kind === "route" ? typeof value.partitionKey === "string" && /^[A-Za-z0-9:_-]{1,160}$/.test(value.partitionKey) : value.shard === undefined && value.partitionKey === undefined; }
function isBroadcastResult(value: unknown, output: Schema): value is BroadcastResult<unknown> { return isRecord(value) && Array.isArray(value.results) && value.results.every((item) => validateSchema(item, output)) && ((value.outcome === "ok" && value.partial === false && Object.keys(value).length === 3) || (value.outcome === "partial" && value.partial === true && Number.isInteger(value.unavailable) && Number(value.unavailable) >= 1 && Object.keys(value).length === 4)); }
function selectHandler(all: HandlerMap | Record<string, HandlerMap>, version: string, method: string): ((...args: unknown[]) => unknown) | undefined { const candidate = all[method]; if (typeof candidate === "function") return candidate; const versioned = all[version]; return isRecord(versioned) && typeof versioned[method] === "function" ? versioned[method] as (...args: unknown[]) => unknown : undefined; }
function internalEndpoint(service: string, port: number, version: string, method: string): URL { if (!validService(service) || !validPort(port) || !validVersion(version) || !validMethod(method)) throw new RPCError("invalid_input", "RPC endpoint is invalid", 500); return new URL(`http://${service}.knotplane.internal:${port}/_knotplane/rpc/${version}/${method}`); }
function signedHeaders(value: { environmentId: string; caller: string; target: string; alias: string; version: string; method: string; nonce: string; expiresAt: number; body: string; key: string }): Record<string, string> { return { "content-type": "application/json", "content-length": String(Buffer.byteLength(value.body)), "x-knotplane-rpc-environment": value.environmentId, "x-knotplane-rpc-caller": value.caller, "x-knotplane-rpc-target": value.target, "x-knotplane-rpc-alias": value.alias, "x-knotplane-rpc-nonce": value.nonce, "x-knotplane-rpc-expires-at": String(value.expiresAt), "x-knotplane-rpc-signature": signatureFor(value) }; }
function signatureFor(value: { environmentId: string; caller: string; target: string; alias: string; version: string; method: string; nonce: string; expiresAt: number; body: string; key: string }): string { return createHmac("sha256", Buffer.from(value.key, "base64url")).update([value.environmentId, value.caller, value.target, value.alias, value.version, value.method, value.nonce, String(value.expiresAt), createHmac("sha256", "").update(value.body).digest("base64url")].join("\n")).digest("base64url"); }
function nodeTransport(value: { url: URL; headers: Record<string, string>; body: string; timeoutMs: number }): Promise<{ status: number; body: string }> { return new Promise((resolve, reject) => { const request = httpRequest(value.url, { method: "POST", headers: value.headers, timeout: value.timeoutMs }, (response) => { const chunks: Buffer[] = []; response.on("data", (chunk: Buffer) => chunks.push(chunk)); response.on("end", () => resolve({ status: response.statusCode ?? 500, body: Buffer.concat(chunks).toString("utf8") })); }); request.once("timeout", () => request.destroy(new Error("timeout"))); request.once("error", reject); request.end(value.body); }); }
function readBody(request: IncomingMessage): Promise<string> { return new Promise((resolve, reject) => { let bytes = 0; const chunks: Buffer[] = []; request.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > 256 * 1024) request.destroy(new Error("too large")); else chunks.push(chunk); }); request.once("end", () => resolve(Buffer.concat(chunks).toString("utf8"))); request.once("error", reject); }); }
function waitFor<T>(work: Promise<T>, ms: number): Promise<T | "timeout"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), ms);
    void work.then((value) => { clearTimeout(timer); resolve(value); });
  });
}
function header(headers: IncomingMessage["headers"], name: string): string { const value = headers[name]; return Array.isArray(value) ? "" : value ?? ""; }
function sameSecret(left: string, right: string): boolean { const a = Buffer.from(left), b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b); }
function safeJson(value: string): unknown { try { return JSON.parse(value); } catch { return undefined; } }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function only(value: Record<string, unknown>, keys: string[]): boolean { return Object.keys(value).every((key) => keys.includes(key)); }
function validService(value: unknown): value is string { return typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value); }
function validAlias(value: unknown): value is string { return typeof value === "string" && value !== "KNOTPLANE_RPC" && /^[A-Z][A-Z0-9_]{0,62}$/.test(value); }
function checkAlias(value: string): string { if (!validAlias(value)) throw new RPCError("invalid_input", "RPC alias is invalid", 500); return value; }
function validVersion(value: unknown): value is string { return typeof value === "string" && /^v[1-9][0-9]{0,5}$/.test(value); }
function validMethod(value: unknown): value is string { return typeof value === "string" && /^[a-z][A-Za-z0-9_]{0,62}$/.test(value) && !new Set<ReservedMethodName>(["then", "constructor", "prototype", "toString", "valueOf", "shard", "route", "broadcast", "withIdempotencyKey"]).has(value as ReservedMethodName); }
function validPort(value: unknown): value is number { return Number.isInteger(value) && Number(value) >= 1024 && Number(value) <= 65_535; }
function validKey(value: string): boolean { return /^[A-Za-z0-9_-]{43}$/.test(value) && Buffer.from(value, "base64url").length === 32; }
