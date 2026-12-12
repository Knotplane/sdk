import { randomUUID } from "node:crypto";
import { Pool, type PoolConfig } from "pg";
import { createClient, type RedisClientType } from "redis";
import type { BindingKind, BindingManifest, BindingValues, Change, ChangeRequest, Environment, GitConnection, GitSource, Operation, ProjectState, ResourceType, ServiceKind, ServiceLimits } from "@knotplane/core";

export type { BindingManifest, BindingValues, Change, ChangeRequest, Environment, GitConnection } from "@knotplane/core";

/** Metadata only. Backup contents and encryption material never leave the Control Plane. */
export type BackupJob = {
  id: string;
  kind: "backup" | "restore";
  status: "queued" | "running" | "succeeded" | "failed";
  projectId: string;
  environmentId: string;
  resourceId: string;
  resourceName: string;
  createdAt: number;
  completedAt?: number | null;
  bytes?: number | null;
  checksum?: string | null;
  error?: string | null;
  backupId?: string | null;
  targetEnvironmentId?: string | null;
  targetResourceId?: string | null;
  targetEnvironmentName?: string | null;
};

export type ControlState = ProjectState & { backups?: BackupJob[] };

export class KnotplaneApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.name = "KnotplaneApiError"; this.status = status; }
}

type SessionStore = { load(): Promise<string | null>; save(value: string | null): Promise<void> };
type RequestOptions = { method?: "GET" | "POST"; body?: unknown; idempotencyKey?: string };

/** The public domains exposed by the P1D–P2 platform gateway. */
export type PlatformDomain =
  | "groups" | "grants"
  | "databases" | "documents" | "buckets" | "sites" | "snapshots"
  | "queues" | "cron" | "mail" | "actors" | "workflows" | "templates"
  | "policies" | "pitr" | "alerts"
  | "workers" | "sessions" | "functions" | "usage" | "bindings"
  | "scale" | "plugins" | "mcp";

export type PlatformApproval = { id: string; specHash: string; expiresAt: number };
export type PlatformApprovalRequired = { approvalRequired: true; approval: PlatformApproval };
export type PlatformRequest = Record<string, unknown> & { environmentId: string; groupId?: string };
export type PlatformResult<T> = T | PlatformApprovalRequired;
export type PlatformCapability = {
  token: string;
  audience: string;
  environmentId: string;
  groupId: string;
};

export type PlatformScope = { environmentId: string; groupId?: string };
export type PlatformDomainClient = {
  call<T = unknown>(action: string, input?: Record<string, unknown>): Promise<PlatformResult<T>>;
  approve<T = unknown>(action: string, approval: PlatformApproval): Promise<T>;
};

/** Typed named entry points mirror the Platform resource families. */
export type PlatformApi = {
  scope: PlatformScope;
  groups: PlatformDomainClient; grants: PlatformDomainClient;
  databases: PlatformDomainClient; documents: PlatformDomainClient; buckets: PlatformDomainClient; sites: PlatformDomainClient; snapshots: PlatformDomainClient;
  queues: PlatformDomainClient; cron: PlatformDomainClient; mail: PlatformDomainClient; actors: PlatformDomainClient; workflows: PlatformDomainClient; templates: PlatformDomainClient;
  policies: PlatformDomainClient; pitr: PlatformDomainClient; alerts: PlatformDomainClient;
  workers: PlatformDomainClient; sessions: PlatformDomainClient; functions: PlatformDomainClient; usage: PlatformDomainClient; bindings: PlatformDomainClient;
  scale: PlatformDomainClient; plugins: PlatformDomainClient; mcp: PlatformDomainClient;
};

export type PlatformGroup = { id: string; environmentId: string; name: string; expiresAt: number | null; pinned: boolean; state: "active" | "deleting" | "deleted"; createdAt: number };
export type PlatformGrant = { id: string; groupId: string; environmentId: string; audience: string; operations: string[]; expiresAt: number };

/**
 * A capability-scoped client for code running inside an application. It never
 * carries or falls back to an owner session cookie.
 */
export class PlatformCapabilityClient {
  readonly baseUrl: string;
  readonly capability: PlatformCapability;
  constructor(baseUrl: string, capability: PlatformCapability) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.capability = capability;
  }
  async call<T = unknown>(domain: PlatformDomain, action: string, input: Omit<PlatformRequest, "environmentId" | "groupId" | "audience"> = {}): Promise<T> {
    return platformFetch<T>(this.baseUrl, domain, action, {
      ...input,
      environmentId: this.capability.environmentId,
      groupId: this.capability.groupId,
      audience: this.capability.audience,
    }, this.capability.token);
  }
}

export class ControlClient {
  private session: string | null = null;
  private readonly baseUrl: string;
  private readonly store?: SessionStore;
  constructor(baseUrl = process.env.KNOTPLANE_URL ?? "http://127.0.0.1:4310/api/v1", store?: SessionStore) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.store = store;
  }
  async restoreSession(): Promise<void> { this.session = await this.store?.load() ?? null; }
  async login(password: string): Promise<void> {
    const response = await this.request("/login", { method: "POST", body: { password } });
    if (!response.ok) await this.throwFor(response);
    const cookies = response.headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
    const cookie = cookies.map((item) => item.match(/(?:^|,\s*)kp_session=([^;]+)/)?.[1]).find((item): item is string => Boolean(item));
    if (!cookie) throw new KnotplaneApiError(500, "Control Plane did not issue a session cookie");
    this.session = `kp_session=${cookie}`;
    await this.store?.save(this.session);
  }
  async logout(): Promise<void> {
    const response = await this.request("/logout", { method: "POST" });
    if (!response.ok) await this.throwFor(response);
    this.session = null;
    await this.store?.save(null);
  }
  async state(): Promise<ControlState> { return this.json<ControlState>("/state"); }
  async createProject(name: string): Promise<{ id: string; name: string }> { return this.json("/projects", { method: "POST", body: { name } }); }
  async createEnvironment(projectId: string, name: string, options: { protected?: boolean } = {}): Promise<Environment> { return this.json("/environments", { method: "POST", body: { projectId, name, ...options } }); }
  async createResource(environmentId: string, name: string, type: ResourceType): Promise<{ resourceId: string; operationId: string }> { return this.json("/resources", { method: "POST", body: { environmentId, name, type }, idempotencyKey: randomUUID() }); }
  async deployService(environmentId: string, name: string, spec: ServiceDeployment): Promise<{ serviceId: string; operationId: string }> { return this.json("/services", { method: "POST", body: { environmentId, name, ...spec }, idempotencyKey: randomUUID() }); }
  async updateService(serviceId: string, spec: ServiceDeployment): Promise<{ serviceId: string; operationId: string }> { return this.json(`/services/${encodeURIComponent(serviceId)}/deploy`, { method: "POST", body: spec, idempotencyKey: randomUUID() }); }
  async rollback(serviceId: string): Promise<{ serviceId: string; operationId: string }> { return this.json(`/services/${encodeURIComponent(serviceId)}/rollback`, { method: "POST", body: {}, idempotencyKey: randomUUID() }); }
  async planChange(change: ChangeRequest): Promise<Change> { return this.json("/changes", { method: "POST", body: change, idempotencyKey: randomUUID() }); }
  async change(id: string): Promise<Change> { return this.json(`/changes/${encodeURIComponent(id)}`); }
  async actOnChange(id: string, action: "approve" | "reject" | "apply" | "retry" | "discard", specHash: string): Promise<Change> { return this.json(`/changes/${encodeURIComponent(id)}/${action}`, { method: "POST", body: { specHash }, idempotencyKey: randomUUID() }); }
  async createPreview(sourceEnvironmentId: string, name: string, ttlHours?: number): Promise<{ environment: Environment; change: Change }> { return this.json("/previews", { method: "POST", body: { sourceEnvironmentId, name, ...(ttlHours === undefined ? {} : { ttlHours }) }, idempotencyKey: randomUUID() }); }
  async closePreview(id: string): Promise<Environment> { return this.json(`/previews/${encodeURIComponent(id)}/close`, { method: "POST", body: {}, idempotencyKey: randomUUID() }); }
  async createBackup(resourceId: string): Promise<BackupJob> { return this.json("/backups", { method: "POST", body: { resourceId }, idempotencyKey: randomUUID() }); }
  async backup(id: string): Promise<BackupJob> { return this.json(`/backups/${encodeURIComponent(id)}`); }
  async restoreBackup(id: string, environmentName: string): Promise<BackupJob> { return this.json(`/backups/${encodeURIComponent(id)}/restore`, { method: "POST", body: { environmentName }, idempotencyKey: randomUUID() }); }
  async createGitConnection(input: { serviceId: string; repositoryId: number; branch: string; secret: string; autoDeploy: boolean; previews: boolean }): Promise<GitConnection> { return this.json("/git/connections", { method: "POST", body: input, idempotencyKey: randomUUID() }); }
  async disconnectGitConnection(id: string): Promise<void> {
    const response = await this.request(`/git/connections/${encodeURIComponent(id)}/disconnect`, { method: "POST", body: {}, idempotencyKey: randomUUID() });
    if (!response.ok) await this.throwFor(response);
  }
  async operation(id: string): Promise<Operation> { return this.json<Operation>(`/operations/${encodeURIComponent(id)}`); }
  async logs(serviceId: string, tail = 100): Promise<string> { const result = await this.json<{ logs: string }>(`/services/${encodeURIComponent(serviceId)}/logs?tail=${Math.max(1, Math.min(1000, tail))}`); return result.logs; }
  async waitForOperation(id: string, timeoutMs = 10 * 60_000): Promise<Operation> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const operation = await this.operation(id);
      if (operation.state === "succeeded") return operation;
      if (operation.state === "failed" || operation.state === "cancelled") throw new KnotplaneApiError(409, operation.error ?? `Operation ${operation.state}`);
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    }
    throw new KnotplaneApiError(408, "Timed out waiting for Knotplane operation");
  }
  async waitForBackup(id: string, timeoutMs = 10 * 60_000): Promise<BackupJob> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const backup = await this.backup(id);
      if (backup.status === "succeeded") return backup;
      if (backup.status === "failed") throw new KnotplaneApiError(409, backup.error ?? `${backup.kind} failed`);
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    }
    throw new KnotplaneApiError(408, "Timed out waiting for Knotplane backup job");
  }
  /** Calls a management-scoped Platform endpoint. Mutating protected environments
   * return an approval record that must be submitted explicitly with approvePlatform.
   */
  async platform<T = unknown>(domain: PlatformDomain, action: string, input: PlatformRequest): Promise<PlatformResult<T>> {
    const response = await this.request(`/platform/${encodeURIComponent(domain)}/${encodeURIComponent(action)}`, { method: "POST", body: input, idempotencyKey: randomUUID() });
    if (response.status === 202) return await response.json() as PlatformApprovalRequired;
    if (!response.ok) await this.throwFor(response);
    return await response.json() as T;
  }
  async approvePlatform<T = unknown>(domain: PlatformDomain, action: string, input: Pick<PlatformRequest, "environmentId" | "groupId">, approval: PlatformApproval): Promise<T> {
    const result = await this.platform<T>(domain, action, { ...input, approval });
    if (isPlatformApprovalRequired(result)) throw new KnotplaneApiError(409, "Platform approval was not accepted");
    return result;
  }
  capabilityClient(capability: PlatformCapability): PlatformCapabilityClient {
    return new PlatformCapabilityClient(this.baseUrl, capability);
  }
  async listGroups(environmentId: string): Promise<PlatformGroup[]> {
    const result = await this.platform<{ groups: PlatformGroup[] }>("groups", "list", { environmentId });
    if (isPlatformApprovalRequired(result)) throw new KnotplaneApiError(409, "A read request unexpectedly requires approval");
    return result.groups;
  }
  async createGroup(environmentId: string, input: { name: string; expiresAt?: number; pinned?: boolean }): Promise<PlatformGroup> {
    return this.platformValue("groups", "create", { environmentId, ...input });
  }
  async issueCapability(environmentId: string, groupId: string, input: { audience: string; operations: string[]; expiresAt: number }): Promise<PlatformGrant & { token: string }> {
    return this.platformValue("grants", "issue", { environmentId, groupId, ...input });
  }
  async listCapabilities(environmentId: string, groupId: string): Promise<PlatformGrant[]> {
    const result = await this.platform<{ capabilities: PlatformGrant[] }>("grants", "list", { environmentId, groupId });
    if (isPlatformApprovalRequired(result)) throw new KnotplaneApiError(409, "A read request unexpectedly requires approval");
    return result.capabilities;
  }
  async revokeCapability(environmentId: string, groupId: string, id: string): Promise<{ revoked: true }> {
    return this.platformValue("grants", "revoke", { environmentId, groupId, id });
  }
  async platformValue<T>(domain: PlatformDomain, action: string, input: PlatformRequest): Promise<T> {
    const result = await this.platform<T>(domain, action, input);
    if (isPlatformApprovalRequired(result)) throw new KnotplaneApiError(409, `Platform ${domain}.${action} requires explicit approval`);
    return result;
  }
  platformApi(scope: PlatformScope): PlatformApi {
    if (!scope.environmentId) throw new Error("Platform scope needs an environment ID");
    const make = (domain: PlatformDomain): PlatformDomainClient => ({
      call: <T>(action: string, input: Record<string, unknown> = {}) => this.platform<T>(domain, action, { ...input, ...scope }),
      approve: <T>(action: string, approval: PlatformApproval) => this.approvePlatform<T>(domain, action, scope, approval),
    });
    return {
      scope,
      groups: make("groups"), grants: make("grants"),
      databases: make("databases"), documents: make("documents"), buckets: make("buckets"), sites: make("sites"), snapshots: make("snapshots"),
      queues: make("queues"), cron: make("cron"), mail: make("mail"), actors: make("actors"), workflows: make("workflows"), templates: make("templates"),
      policies: make("policies"), pitr: make("pitr"), alerts: make("alerts"),
      workers: make("workers"), sessions: make("sessions"), functions: make("functions"), usage: make("usage"), bindings: make("bindings"),
      scale: make("scale"), plugins: make("plugins"), mcp: make("mcp"),
    };
  }
  private async json<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.request(path, options);
    if (!response.ok) await this.throwFor(response);
    return await response.json() as T;
  }
  private async throwFor(response: Response): Promise<never> {
    const body = await response.json().catch(() => ({ error: "Invalid JSON response" })) as { error?: unknown };
    throw new KnotplaneApiError(response.status, typeof body.error === "string" ? body.error : `Request failed with ${response.status}`);
  }
  private async request(path: string, options: RequestOptions): Promise<Response> {
    const headers = new Headers({ accept: "application/json" });
    if (this.session) headers.set("cookie", this.session);
    if (options.body !== undefined) headers.set("content-type", "application/json");
    if (options.idempotencyKey) headers.set("idempotency-key", options.idempotencyKey);
    return fetch(`${this.baseUrl}${path}`, { method: options.method ?? "GET", headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  }
}

export function isPlatformApprovalRequired(value: unknown): value is PlatformApprovalRequired {
  return Boolean(value && typeof value === "object" && (value as { approvalRequired?: unknown }).approvalRequired === true);
}

async function platformFetch<T>(baseUrl: string, domain: PlatformDomain, action: string, input: PlatformRequest, token: string): Promise<T> {
  if (!/^kp_cap_[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("Knotplane capability token is invalid");
  const response = await fetch(`${baseUrl}/platform/${encodeURIComponent(domain)}/${encodeURIComponent(action)}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: "Invalid JSON response" })) as { error?: unknown };
    throw new KnotplaneApiError(response.status, typeof body.error === "string" ? body.error : `Request failed with ${response.status}`);
  }
  return await response.json() as T;
}

export type ServiceDeployment = { image?: string; git?: GitSource; kind?: ServiceKind; port?: number; domains?: string[]; variables?: Record<string, string>; preDeploy?: string[]; bindings?: Record<string, string>; links?: Record<string, string>; limits?: ServiceLimits };

export type ServiceClient = { readonly origin: string; fetch(path: string, init?: RequestInit): Promise<Response> };
const privateServiceNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Returns the private URL for any web service in this Knotplane environment.
 * Service names resolve on the environment's private network. This does not
 * create a Binding or expose credentials.
 */
export function privateServiceOrigin(name: string, port: number): string {
  if (!privateServiceNamePattern.test(name)) throw new Error("Knotplane private service name must be a lowercase DNS label");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Knotplane private service port must be between 1 and 65535");
  return `http://${name}.knotplane.internal:${port}`;
}

/** Creates a safe client for an explicitly named service on this environment's private network. */
export function privateService(name: string, port: number): ServiceClient {
  return service(privateServiceOrigin(name, port));
}

/** Validates a URL supplied by a declared Knotplane service binding. */
export function serviceOrigin(value: string | undefined, alias = "service"): string {
  if (!value) throw new Error(`Knotplane service binding ${alias} has no runtime value`);
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`Knotplane service binding ${alias} has an invalid URL`); }
  if (url.protocol !== "http:" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.knotplane\.internal$/.test(url.hostname) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`Knotplane service binding ${alias} must be an internal HTTP service URL`);
  }
  return url.origin;
}

/** Fetches only relative paths on an already-declared internal service origin. */
export function service(origin: string): ServiceClient {
  const safeOrigin = serviceOrigin(origin);
  return Object.freeze({
    origin: safeOrigin,
    async fetch(path: string, init: RequestInit = {}): Promise<Response> {
      if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) throw new Error("Knotplane service fetch requires a relative path beginning with /");
      const destination = new URL(path, safeOrigin);
      if (destination.origin !== safeOrigin) throw new Error("Knotplane service fetch cannot leave the declared service");
      const headers = new Headers(init.headers);
      headers.delete("authorization");
      headers.delete("cookie");
      return fetch(destination, { ...init, headers, credentials: "omit", redirect: "error" });
    }
  });
}

const postgresPools = new Map<string, Pool>();
const valkeyClients = new Map<string, RedisClientType>();

export function postgres(url: string, options: PoolConfig = {}): Pool {
  let pool = postgresPools.get(url);
  if (!pool) { pool = new Pool({ connectionString: url, ...options }); postgresPools.set(url, pool); }
  return pool;
}

export async function valkey(url: string): Promise<RedisClientType> {
  let client = valkeyClients.get(url);
  if (!client) {
    client = createClient({ url, socket: { connectTimeout: 10_000 } });
    client.on("error", () => undefined);
    valkeyClients.set(url, client);
  }
  if (!client.isOpen) await client.connect();
  return client;
}

export async function dispose(): Promise<void> {
  await Promise.all([...postgresPools.values()].map((pool) => pool.end()));
  await Promise.all([...valkeyClients.values()].filter((client) => client.isOpen).map((client) => client.close()));
  postgresPools.clear();
  valkeyClients.clear();
}

export function bindings<Manifest extends BindingManifest>(manifest: Manifest, source: Record<string, string | undefined> = process.env): BindingValues<Manifest> {
  if (Object.keys(manifest).length === 0) return Object.freeze({}) as BindingValues<Manifest>;
  const declared = parseManifest(source.KNOTPLANE_BINDINGS);
  const values: Record<string, string> = {};
  for (const [alias, kind] of Object.entries(manifest)) {
    if (declared[alias] !== kind) throw new Error(`Knotplane binding ${alias} is missing or has the wrong type`);
    const value = source[alias];
    if (!value) throw new Error(`Knotplane binding ${alias} has no runtime value`);
    validateBindingValue(alias, kind, value);
    values[alias] = value;
  }
  return Object.freeze(values) as BindingValues<Manifest>;
}

function parseManifest(value: string | undefined): Record<string, BindingKind> {
  if (!value) throw new Error("KNOTPLANE_BINDINGS is not set");
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("manifest must be an object");
    for (const item of Object.values(parsed as Record<string, unknown>)) if (item !== "postgresql" && item !== "valkey") throw new Error("manifest has an unknown binding type");
    return parsed as Record<string, BindingKind>;
  } catch (error) { throw new Error(`Knotplane binding manifest is invalid: ${error instanceof Error ? error.message : "unknown error"}`); }
}

function validateBindingValue(alias: string, kind: BindingKind, value: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`Knotplane binding ${alias} has an invalid URL`); }
  if (kind === "postgresql" && (url.protocol !== "postgres:" && url.protocol !== "postgresql:")) throw new Error(`Knotplane binding ${alias} must be a PostgreSQL URL`);
  if (kind === "valkey" && (url.protocol !== "redis:" && url.protocol !== "rediss:")) throw new Error(`Knotplane binding ${alias} must be a Valkey URL`);
}
