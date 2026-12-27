import { randomUUID } from "node:crypto";
import { Pool, type PoolConfig } from "pg";
import { createClient, type RedisClientType } from "redis";
import type { BindingKind, BindingManifest, BindingValues, Change, ChangeRequest, Environment, EnvironmentSyncSelection, GitConnection, GitSource, Operation, ProjectState, RPCBinding, RPCContract, ResourceType, ServiceKind, ServiceLimits, ServiceVolume } from "@knotplane/core";

export type { BindingManifest, BindingValues, Change, ChangeRequest, Environment, EnvironmentSyncSelection, GitConnection, RPCBinding, RPCContract } from "@knotplane/core";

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
export type RPCUsageItem = { caller: string; target: string; version: string; method: string; outcome: "ok" | "denied" | "invalid_input" | "invalid_output" | "timeout" | "saturated" | "unavailable" | "error" | "partial"; count: number; durationMs: number };
export type ServiceRPCPlan = { rpc?: RPCContract | null; rpcBindings?: Readonly<Record<string, RPCBinding>> | null };
/** A repository explicitly allowed by the instance's installed GitHub App. */
export type GitHubAppRepository = { installationId: number; repositoryId: number; repository: string; defaultBranch: string; private: boolean };
export type GitHubAppConnectionInput = { serviceId: string; installationId: number; repositoryId: number; branch: string; autoDeploy: boolean; previews: boolean };
export type GitHubAppImportInput = { environmentId: string; installationId: number; repositoryId: number; name: string; kind: "web" | "bot"; branch?: string; port?: number; domains?: readonly string[]; subdirectory?: string; autoDeploy: boolean; previews: boolean };
export type GitHubAppImport = { change: Change; repository: string; branch: string; sha: string; serviceId?: string };
/** Names and optimistic-concurrency version for one shared-variable scope.
 * Values are deliberately never returned by the Control Plane. */
export type SharedVariableMetadata = { names: string[]; version: string };
export type SharedVariableUpdate = { version: string; set?: Readonly<Record<string, string>>; unset?: readonly string[] };
export type SharedVariableScope = "projects" | "environments";
export type TeamRole = "owner" | "admin" | "developer" | "viewer";
/** Team membership is metadata only; no credentials or session material are exposed. */
export type TeamMember = { id: string; email: string | null; displayName?: string | null; role: TeamRole; projectId?: string | null; environmentId?: string | null; createdAt?: number };
export type TeamInvitation = { id: string; email: string; role: Exclude<TeamRole, "owner">; projectId?: string | null; environmentId?: string | null; expiresAt?: number; createdAt?: number };
export type TeamInvitationInput = { email: string; role: "admin" | "developer" | "viewer"; projectId?: string; environmentId?: string; expiresAt?: number };
export type TeamDetails = { members: TeamMember[]; invitations: TeamInvitation[] };
export type TeamInvitationResult = { invitation: TeamInvitation; /** Display once; callers must not write this to config or logs. */ token: string };
export type ServiceConsoleResult = { exitCode: number; output: string; truncated: boolean };
/** Application-error release metadata. This management API uses the signed-in
 * Control Plane session and is intentionally separate from ingest-only keys. */
export type ObservabilityReleaseInput = {
  version: string;
  environment?: string;
  commitSha?: string;
  repository?: string;
  pullNumber?: number;
  deploymentId?: string;
  nativeServiceId?: string;
};
export type ObservabilityRelease = ObservabilityReleaseInput & { id: string; projectId: string; createdAt?: number };
export type SourceMapUploadInput = { releaseId: string; artifact: string; content: string };
/** A short-lived, loopback-only tunnel grant. The token is never persisted by the SDK. */
export type ServiceTunnel = { host: "127.0.0.1"; port: number; token: string; expiresAt: number; servicePort: number; protocol: "knotplane-tunnel/1" };

export class KnotplaneApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.name = "KnotplaneApiError"; this.status = status; }
}

type SessionStore = { load(): Promise<string | null>; save(value: string | null): Promise<void> };
type RequestOptions = { method?: "GET" | "POST" | "DELETE"; body?: unknown; idempotencyKey?: string; browserOrigin?: boolean };
const platformRoutePattern = /^[a-z][A-Za-z0-9_-]{0,62}$/;
const githubRepositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The public domains exposed by the P1D–P2 platform gateway. */
export type PlatformDomain =
  | "groups" | "grants"
  | "databases" | "documents" | "buckets" | "sites" | "snapshots"
  | "queues" | "cron" | "mail" | "actors" | "workflows" | "templates"
  | "policies" | "pitr" | "alerts"
  | "workers" | "sessions" | "functions" | "usage" | "bindings"
  | "app-tools" | "scale" | "plugins" | "mcp"
  | "s3" | "access" | "rate-limits" | "http-cache"
  | "streams" | "pipelines" | "analytics" | "secrets" | "flags"
  | "ai-gateway" | "vectors" | "images" | "browser";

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
export type RouteAccessInput = { serviceId: string; pathPrefix: string; mode: "public" | "member"; rateLimitId?: string; cachePolicyId?: string };
export type RateLimitInput = { serviceId: string; name: string; limit: number; windowSeconds: number; key: "ip" | "token" | "user" };
export type HttpCacheInput = { serviceId: string; name: string; ttlSeconds: number };
export type StreamSchema = Record<string, { type: "string" | "number" | "boolean" | "object" | "array"; required?: boolean }>;
export type VectorValue = { key: string; values: readonly number[]; metadata?: Record<string, unknown> };
export type AiBindingInput = { name: string; provider: "openai-compatible"; endpoint: string; model: string; region: string; maxRequestsPerMinute?: number; budgetMicroUsd?: number; timeoutMs?: number; maxRetries?: number; storeResponses?: boolean };
export type S3ProviderInput = { endpoint: string; region?: string; bucket: string; prefix?: string; accessKeyId: string; secretAccessKey: string };
export type ServiceConfigBindings = {
  /** Uses a service capability whose audience must be `service:<uuid>`. */
  secrets: { read(input: { name: string }): Promise<{ name: string; value: string; version: number; expiresAt: number }> };
  /** Uses the same bound service capability; no service ID can be supplied. */
  flags: { evaluate(input: { name: string; subject: string }): Promise<{ name: string; enabled: boolean; version: number }> };
};

export type SandboxRunInput = {
  sessionId: string;
  command: readonly string[];
  /** New, workspace-relative output paths. Defaults to no requested output files. */
  artifacts?: readonly string[];
  timeoutMs?: number;
  memoryMB?: number;
  cpuMillis?: number;
  pids?: number;
  outputBytes?: number;
};
export type SandboxRunOutput = {
  command: string[];
  stdout: string;
  exitCode: number | null;
  /** The workspace-relative bounded stdout log written for every run. */
  artifactPath: string;
  /** Requested output files that the successful sandbox actually produced. */
  artifacts: string[];
};
export type SandboxRunResult = {
  id: string;
  status: "succeeded" | "failed" | "timed_out" | string;
  startedAt: number;
  completedAt: number | null;
  durationMs: number | null;
  output: SandboxRunOutput | null;
  error: string | null;
};
export type SessionPreviewInput = {
  sessionId: string;
  /** Explicit static files to publish after a sandbox run, including index.html. */
  paths: readonly string[];
};
export type SessionPreview = { sessionId: string; siteId: string; revision: number; urlPath: string; expiresAt: number };
export type RuntimeUsageInput = {
  since?: number;
  limit?: number;
  sessionId?: string;
  /** `usage/list` only: opt into the richer report while retaining its legacy default. */
  detail?: boolean;
};
export type AppToolTarget =
  | { targetDomain: "databases"; targetAction: "select" | "getRow" | "export" }
  | { targetDomain: "documents" | "buckets"; targetAction: "get" | "export" };
export type AppToolDefinition = AppToolTarget & {
  id: string;
  name: string;
  workerId: string;
  sourceGroupId: string;
  targetResourceId: string;
  status: "active" | "revoked";
  expiresAt: number;
  createdAt: number;
};
export type CreateAppToolInput = AppToolTarget & {
  name: string;
  workerId: string;
  targetResourceId: string;
  expiresAt: number;
};
export type DataSchema = Record<string, "string" | "number" | "boolean" | "object" | "array" | "null">;
export type DataTableDefinition = { table: string; schema: DataSchema; indexes?: readonly string[] };
export type DocumentCollectionDefinition = { collection: string; schema: DataSchema; indexes?: readonly string[] };
export type DataQuery = { resourceId: string; table?: string; collection?: string; where?: Record<string, string | number | boolean | null>; limit?: number };
export type PlatformResources = {
  sessions: {
    sandbox(input: SandboxRunInput): Promise<PlatformResult<SandboxRunResult>>;
    preview(input: SessionPreviewInput): Promise<PlatformResult<SessionPreview>>;
    files(input: { sessionId: string; fileAction: "list" | "read" | "write" | "delete"; path?: string; content?: string; expectedRevision?: number }): Promise<PlatformResult<unknown>>;
    usage(input?: RuntimeUsageInput): Promise<PlatformResult<unknown>>;
    usageReport(input?: Omit<RuntimeUsageInput, "detail">): Promise<PlatformResult<unknown>>;
    usageRuns(input?: Omit<RuntimeUsageInput, "detail">): Promise<PlatformResult<unknown>>;
  };
  databases: {
    createTable(input: { resourceId: string } & DataTableDefinition): Promise<PlatformResult<unknown>>;
    putRow(input: { resourceId: string; table: string; id: string; value: Record<string, unknown>; expectedRevision?: number }): Promise<PlatformResult<unknown>>;
    queryRows(input: DataQuery & { table: string }): Promise<PlatformResult<unknown>>;
    transaction(input: { resourceId: string; operations: readonly Record<string, unknown>[] }): Promise<PlatformResult<unknown>>;
  };
  documents: {
    createCollection(input: { resourceId: string } & DocumentCollectionDefinition): Promise<PlatformResult<unknown>>;
    put(input: { resourceId: string; collection?: string; key: string; value: Record<string, unknown>; expectedRevision?: number }): Promise<PlatformResult<unknown>>;
    query(input: DataQuery & { collection?: string }): Promise<PlatformResult<unknown>>;
    batch(input: { resourceId: string; operations: readonly Record<string, unknown>[] }): Promise<PlatformResult<unknown>>;
  };
  /** Named, capability-constrained application tools, implemented by app-tools. */
  tools: {
    list(): Promise<PlatformResult<AppToolDefinition[]>>;
    create(input: CreateAppToolInput): Promise<PlatformResult<AppToolDefinition>>;
    revoke(input: { toolId: string }): Promise<PlatformResult<AppToolDefinition>>;
    invoke(input: { toolId: string; input: Record<string, unknown> }): Promise<PlatformResult<unknown>>;
  };
  routePolicies: {
    access: { create(input: RouteAccessInput): Promise<PlatformResult<{ id: string }>>; update(input: RouteAccessInput & { id: string }): Promise<PlatformResult<{ id: string }>>; remove(input: { serviceId: string; id: string }): Promise<PlatformResult<{ deleted: true }>>; issue(input: { policyId: string; userId: string; ttlSeconds?: number }): Promise<PlatformResult<{ token: string; expiresAt: number }>>; };
    rateLimits: { create(input: RateLimitInput): Promise<PlatformResult<{ id: string }>>; update(input: RateLimitInput & { id: string }): Promise<PlatformResult<{ id: string }>>; remove(input: { serviceId: string; id: string }): Promise<PlatformResult<{ deleted: true }>>; };
    httpCache: { create(input: HttpCacheInput): Promise<PlatformResult<{ id: string }>>; update(input: HttpCacheInput & { id: string }): Promise<PlatformResult<{ id: string }>>; purge(input: { serviceId: string; id: string }): Promise<PlatformResult<{ purged: true }>>; remove(input: { serviceId: string; id: string }): Promise<PlatformResult<{ deleted: true }>>; };
  };
  streams: {
    create(input: { name: string; retentionMs?: number; schema?: StreamSchema }): Promise<PlatformResult<unknown>>;
    list(): Promise<PlatformResult<unknown>>; publish(input: { streamId: string; body: Record<string, unknown>; sourceId?: string }): Promise<PlatformResult<unknown>>;
    subscribe(input: { streamId: string; name: string }): Promise<PlatformResult<unknown>>;
    consume(input: { streamId: string; subscriberId: string; limit?: number }): Promise<PlatformResult<unknown>>;
    ack(input: { streamId: string; subscriberId: string; sequence: number }): Promise<PlatformResult<unknown>>;
    replay(input: { streamId: string; subscriberId: string; fromSequence?: number }): Promise<PlatformResult<unknown>>;
    deadLetters(input: { streamId: string; limit?: number }): Promise<PlatformResult<unknown>>;
  };
  pipelines: { create(input: { name: string; streamId: string; transform: Record<string, unknown>; sink: { domain: "documents" | "buckets"; resourceId: string } }): Promise<PlatformResult<unknown>>; list(): Promise<PlatformResult<unknown>>; get(input: { pipelineId: string }): Promise<PlatformResult<unknown>>; run(input: { pipelineId: string; limit?: number }): Promise<PlatformResult<unknown>>; };
  analytics: { query(input?: { pipelineId?: string; from?: number; to?: number; limit?: number }): Promise<PlatformResult<unknown>>; };
  configuration: {
    secrets: { create(input: { name: string; value: string; serviceId: string; expiresInSeconds?: number }): Promise<PlatformResult<unknown>>; rotate(input: { secretId: string; value: string; expiresInSeconds?: number }): Promise<PlatformResult<unknown>>; revoke(input: { secretId: string; versionId?: string }): Promise<PlatformResult<unknown>>; list(): Promise<PlatformResult<unknown>>; };
    flags: { create(input: { name: string; serviceId: string; enabled?: boolean; rolloutPercent?: number; targets?: readonly string[] }): Promise<PlatformResult<unknown>>; update(input: { flagId: string; enabled?: boolean; rolloutPercent?: number; targets?: readonly string[] }): Promise<PlatformResult<unknown>>; list(): Promise<PlatformResult<unknown>>; history(input: { flagId: string }): Promise<PlatformResult<unknown>>; remove(input: { flagId: string }): Promise<PlatformResult<unknown>>; };
  };
  ai: {
    configure(input: AiBindingInput & { credential: string }): Promise<PlatformResult<unknown>>; list(): Promise<PlatformResult<unknown>>; setModel(input: { bindingId: string; model: string }): Promise<PlatformResult<unknown>>; invoke(input: { bindingId: string; input: unknown; maxOutputTokens?: number; idempotencyKey?: string }): Promise<PlatformResult<unknown>>; usage(input: { bindingId: string }): Promise<PlatformResult<unknown>>; remove(input: { bindingId: string }): Promise<PlatformResult<unknown>>;
    vectors: { create(input: { name: string; dimension: number; maxVectors?: number; maxBytes?: number }): Promise<PlatformResult<unknown>>; list(): Promise<PlatformResult<unknown>>; upsert(input: { indexId: string; namespace?: string; vectors: readonly VectorValue[] }): Promise<PlatformResult<unknown>>; query(input: { indexId: string; namespace?: string; values: readonly number[]; topK?: number; filter?: Record<string, unknown> }): Promise<PlatformResult<unknown>>; remove(input: { indexId: string; namespace?: string; keys?: readonly string[] }): Promise<PlatformResult<unknown>>; usage(input: { indexId: string }): Promise<PlatformResult<unknown>>; };
  };
  s3: { create(input: { name: string; quotaBytes?: number; versioning?: boolean; ttlMs?: number; provider?: S3ProviderInput }): Promise<PlatformResult<unknown>>; list(): Promise<PlatformResult<unknown>>; get(input: { storeId: string }): Promise<PlatformResult<unknown>>; update(input: { storeId: string; expectedRevision: number; quotaBytes?: number; versioning?: boolean; ttlMs?: number; provider?: S3ProviderInput }): Promise<PlatformResult<unknown>>; remove(input: { storeId: string; expectedRevision: number }): Promise<PlatformResult<unknown>>; listObjects(input: { storeId: string; prefix?: string; limit?: number }): Promise<PlatformResult<unknown>>; versions(input: { storeId: string; key: string }): Promise<PlatformResult<unknown>>; presign(input: { storeId: string; operation: "get" | "put" | "list" | "delete" | "multipart-create" | "multipart-upload" | "multipart-complete"; key?: string; prefix?: string; versionId?: string; uploadId?: string; partNumber?: number; expiresInMs?: number }): Promise<PlatformResult<unknown>>; };
  media: { image(input: { storeId: string; sourceKey: string; resultKey?: string; format?: "png" | "jpeg" | "webp" | "avif"; width?: number; height?: number; quality?: number; fit?: "cover" | "contain" | "inside" | "outside" }): Promise<PlatformResult<unknown>>; browserCapture(input: { storeId: string; sourceKey: string; url: string; resultKey?: string; format?: "png" | "jpeg" | "webp"; width?: number; height?: number; quality?: number }): Promise<PlatformResult<unknown>>; browserPdf(input: { storeId: string; sourceKey: string; url: string; resultKey?: string; width?: number; height?: number }): Promise<PlatformResult<unknown>>; };
};

/** Typed named entry points mirror the Platform resource families. */
export type PlatformApi = {
  scope: PlatformScope;
  groups: PlatformDomainClient; grants: PlatformDomainClient;
  databases: PlatformDomainClient; documents: PlatformDomainClient; buckets: PlatformDomainClient; sites: PlatformDomainClient; snapshots: PlatformDomainClient;
  queues: PlatformDomainClient; cron: PlatformDomainClient; mail: PlatformDomainClient; actors: PlatformDomainClient; workflows: PlatformDomainClient; templates: PlatformDomainClient;
  policies: PlatformDomainClient; pitr: PlatformDomainClient; alerts: PlatformDomainClient;
  workers: PlatformDomainClient; sessions: PlatformDomainClient; functions: PlatformDomainClient; usage: PlatformDomainClient; bindings: PlatformDomainClient;
  /** The app-tools gateway; named tools are exposed on platformResources().tools. */
  appTools: PlatformDomainClient;
  scale: PlatformDomainClient; plugins: PlatformDomainClient; mcp: PlatformDomainClient;
  s3: PlatformDomainClient; access: PlatformDomainClient; rateLimits: PlatformDomainClient; httpCache: PlatformDomainClient;
  streams: PlatformDomainClient; pipelines: PlatformDomainClient; analytics: PlatformDomainClient; secrets: PlatformDomainClient; flags: PlatformDomainClient;
  aiGateway: PlatformDomainClient; vectors: PlatformDomainClient; images: PlatformDomainClient; browser: PlatformDomainClient;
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
    validatePlatformRoute(domain, action);
    return platformFetch<T>(this.baseUrl, domain, action, {
      ...input,
      environmentId: this.capability.environmentId,
      groupId: this.capability.groupId,
      audience: this.capability.audience,
    }, this.capability.token);
  }
  /** Named application bindings for a single authenticated service identity.
   * The client rejects a non-service audience before issuing a network call. */
  serviceBindings(): ServiceConfigBindings {
    if (!/^service:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(this.capability.audience))
      throw new Error("Named configuration bindings require a service:<uuid> capability audience");
    return Object.freeze({
      secrets: Object.freeze({ read: (input: { name: string }) => this.call<{ name: string; value: string; version: number; expiresAt: number }>("secrets", "read", input) }),
      flags: Object.freeze({ evaluate: (input: { name: string; subject: string }) => this.call<{ name: string; enabled: boolean; version: number }>("flags", "evaluate", input) }),
    });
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
    await this.saveSessionCookie(response);
  }
  /** Signs in an invited team member. Server-side scopes limit every later request. */
  async loginTeam(email: string, password: string): Promise<void> {
    const response = await this.request("/team/login", { method: "POST", body: { email, password } });
    if (!response.ok) await this.throwFor(response);
    await this.saveSessionCookie(response);
  }
  /** Redeems a one-time invitation token and persists only the issued session. */
  async redeemTeamInvitation(token: string, password: string, displayName?: string): Promise<void> {
    const response = await this.request("/team/invitations/redeem", { method: "POST", body: { token, password, ...(displayName === undefined ? {} : { displayName }) } });
    if (!response.ok) await this.throwFor(response);
    await this.saveSessionCookie(response);
  }
  /** Owner-only team directory and pending invitation metadata. */
  async team(): Promise<TeamDetails> { return this.json("/team"); }
  /** Owner-only invitation creation. The returned token is one-time sensitive output. */
  async inviteTeamMember(input: TeamInvitationInput): Promise<TeamInvitationResult> {
    return this.json("/team/invitations", { method: "POST", body: input, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  async deleteTeamInvitation(id: string): Promise<void> {
    const response = await this.request(`/team/invitations/${encodeURIComponent(id)}`, { method: "DELETE", idempotencyKey: randomUUID(), browserOrigin: true });
    if (!response.ok) await this.throwFor(response);
  }
  /** Removes one scoped membership. Project scope is mandatory; omit the
   * environment only to remove the project-wide membership. */
  async deleteTeamMember(id: string, scope: { projectId: string; environmentId?: string }): Promise<void> {
    if (!scope.projectId || scope.projectId.length > 128 || (scope.environmentId !== undefined && (!scope.environmentId || scope.environmentId.length > 128))) throw new Error("Team membership removal needs a valid project scope");
    const response = await this.request(`/team/members/${encodeURIComponent(id)}`, { method: "DELETE", body: { projectId: scope.projectId, ...(scope.environmentId === undefined ? {} : { environmentId: scope.environmentId }) }, idempotencyKey: randomUUID(), browserOrigin: true });
    if (!response.ok) await this.throwFor(response);
  }
  /** Owner-only Prometheus/OpenMetrics scrape. No browser-origin header is added. */
  async metrics(): Promise<string> {
    const response = await this.request("/observability/metrics", { method: "GET" });
    if (!response.ok) await this.throwFor(response);
    return response.text();
  }
  /** Owner-only redacted audit metadata. Values, payloads and secret material are absent. */
  async audit(limit?: number): Promise<{ events: Array<{ id: string; actor: string; action: string; targetId: string | null; createdAt: number }> }> {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000)) throw new Error("Audit limit must be an integer from 1 to 1000");
    const query = limit === undefined ? "" : `?limit=${limit}`;
    return this.json(`/observability/audit${query}`);
  }
  /** Owner-only, operator-configured OTLP metrics export. It accepts no endpoint or credentials from a caller. */
  async exportOtlpMetrics(): Promise<{ exported: number }> {
    return this.json("/observability/metrics/export", { method: "POST", body: {}, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  /** Registers a release for an Observability project. It requires the normal
   * project-scoped management session, never an application ingest key. */
  async createObservabilityRelease(projectId: string, input: ObservabilityReleaseInput): Promise<ObservabilityRelease> {
    observabilityId(projectId, "project ID");
    validateObservabilityRelease(input);
    return this.json(`/observability/projects/${encodeURIComponent(projectId)}/releases`, { method: "POST", body: input, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  /** Uploads one Source Map after its release exists. Source Maps remain behind
   * authenticated management APIs and are never fetched through public ingest. */
  async uploadObservabilitySourceMap(projectId: string, input: SourceMapUploadInput): Promise<{ id: string }> {
    observabilityId(projectId, "project ID");
    observabilityId(input.releaseId, "release ID");
    if (typeof input.artifact !== "string" || !input.artifact || input.artifact.length > 2_048 || typeof input.content !== "string" || input.content.length > 5 * 1024 * 1024) throw new Error("Observability source map is invalid");
    return this.json(`/observability/projects/${encodeURIComponent(projectId)}/source-maps`, { method: "POST", body: input, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  private async saveSessionCookie(response: Response): Promise<void> {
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
  /** Lists names and a version. Secret values never leave Control. */
  async sharedVariables(scope: SharedVariableScope, id: string): Promise<SharedVariableMetadata> {
    return this.json(`/${scope}/${sharedVariableId(id)}/variables`);
  }
  /** Atomically updates one scope. `version` rejects stale writes and values
   * are write-only. */
  async updateSharedVariables(scope: SharedVariableScope, id: string, input: SharedVariableUpdate): Promise<SharedVariableMetadata> {
    const set = input.set === undefined ? {} : { ...input.set };
    const unset = input.unset === undefined ? [] : [...input.unset];
    return this.json(`/${scope}/${sharedVariableId(id)}/variables`, {
      method: "POST", body: { version: input.version, set, unset }, idempotencyKey: randomUUID(), browserOrigin: true,
    });
  }
  /** Creates a managed resource. PostgreSQL may opt into immutable PgBouncer at creation. */
  async createResource(environmentId: string, name: string, type: ResourceType, options: { pool?: "pgbouncer" } = {}): Promise<{ resourceId: string; operationId: string }> {
    if (options.pool !== undefined && (type !== "postgresql" || options.pool !== "pgbouncer")) throw new Error("Only PostgreSQL supports the pgbouncer pool option");
    return this.json("/resources", { method: "POST", body: { environmentId, name, type, ...options }, idempotencyKey: randomUUID() });
  }
  /** Owner-only, bounded command execution for a running managed service. */
  async serviceConsole(serviceId: string, command: readonly string[]): Promise<ServiceConsoleResult> {
    if (!validArgv(command)) throw new Error("Service console command must be a safe non-empty argv array");
    return this.json(`/services/${encodeURIComponent(serviceId)}/console`, { method: "POST", body: { command: [...command] }, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  /** Owner-only issuance of a short-lived tunnel grant. The Agent keeps the service private. */
  async createServiceTunnel(serviceId: string, input: { port?: number; ttlMs?: number } = {}): Promise<ServiceTunnel> {
    if ((input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535)) || (input.ttlMs !== undefined && (!Number.isInteger(input.ttlMs) || input.ttlMs < 1_000 || input.ttlMs > 3_600_000))) throw new Error("Service tunnel options are invalid");
    return this.json(`/services/${encodeURIComponent(serviceId)}/tunnel`, { method: "POST", body: input, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  async deployService(environmentId: string, name: string, spec: ServiceDeployment): Promise<{ serviceId: string; operationId: string }> { return this.json("/services", { method: "POST", body: { environmentId, name, ...spec }, idempotencyKey: randomUUID() }); }
  async updateService(serviceId: string, spec: ServiceDeployment): Promise<{ serviceId: string; operationId: string }> { return this.json(`/services/${encodeURIComponent(serviceId)}/deploy`, { method: "POST", body: spec, idempotencyKey: randomUUID() }); }
  /** Plans an RPC contract/binding update while preserving every other service field. */
  async planServiceRPC(serviceId: string, plan: ServiceRPCPlan): Promise<Change> { return this.json(`/services/${encodeURIComponent(serviceId)}/rpc/plan`, { method: "POST", body: plan, idempotencyKey: randomUUID() }); }
  /** Aggregated, redacted method usage for a receiver service. */
  async serviceRPCUsage(serviceId: string): Promise<{ items: RPCUsageItem[] }> { return this.json(`/services/${encodeURIComponent(serviceId)}/rpc/usage`); }
  async rollback(serviceId: string): Promise<{ serviceId: string; operationId: string }> { return this.json(`/services/${encodeURIComponent(serviceId)}/rollback`, { method: "POST", body: {}, idempotencyKey: randomUUID() }); }
  async planChange(change: ChangeRequest): Promise<Change> { return this.json("/changes", { method: "POST", body: change, idempotencyKey: randomUUID() }); }
  /** Plans an explicit subset of one Environment. This never falls back to a full sync. */
  async planSelectedEnvironmentSync(input: { environmentId: string; sourceEnvironmentId: string; selection: EnvironmentSyncSelection }): Promise<Change> {
    return this.json("/changes/sync", {
      method: "POST",
      body: {
        environmentId: input.environmentId,
        sourceEnvironmentId: input.sourceEnvironmentId,
        selection: { services: [...input.selection.services], resources: [...input.selection.resources] },
      },
      idempotencyKey: randomUUID(),
    });
  }
  async change(id: string): Promise<Change> { return this.json(`/changes/${encodeURIComponent(id)}`); }
  async actOnChange(id: string, action: "approve" | "reject" | "apply" | "retry" | "discard", specHash: string): Promise<Change> { return this.json(`/changes/${encodeURIComponent(id)}/${action}`, { method: "POST", body: { specHash }, idempotencyKey: randomUUID() }); }
  async createPreview(sourceEnvironmentId: string, name: string, ttlHours?: number): Promise<{ environment: Environment; change: Change }> { return this.json("/previews", { method: "POST", body: { sourceEnvironmentId, name, ...(ttlHours === undefined ? {} : { ttlHours }) }, idempotencyKey: randomUUID() }); }
  async closePreview(id: string): Promise<Environment> { return this.json(`/previews/${encodeURIComponent(id)}/close`, { method: "POST", body: {}, idempotencyKey: randomUUID() }); }
  async createBackup(resourceId: string): Promise<BackupJob> { return this.json("/backups", { method: "POST", body: { resourceId }, idempotencyKey: randomUUID() }); }
  async backup(id: string): Promise<BackupJob> { return this.json(`/backups/${encodeURIComponent(id)}`); }
  async restoreBackup(id: string, environmentName: string): Promise<BackupJob> { return this.json(`/backups/${encodeURIComponent(id)}/restore`, { method: "POST", body: { environmentName }, idempotencyKey: randomUUID() }); }
  async createGitConnection(input: { serviceId: string; repositoryId: number; branch: string; secret: string; autoDeploy: boolean; previews: boolean }): Promise<GitConnection> { return this.json("/git/connections", { method: "POST", body: input, idempotencyKey: randomUUID() }); }
  /** Lists metadata for repositories the already-configured GitHub App may deploy. */
  async githubAppRepositories(): Promise<GitHubAppRepository[]> {
    return githubAppRepositories(await this.json<unknown>("/github-app/repositories"));
  }
  /** Connects one service to a repository already permitted to the GitHub App. No key or webhook secret is accepted. */
  async createGitHubAppConnection(input: GitHubAppConnectionInput): Promise<GitConnection> {
    return this.json("/github-app/connections", { method: "POST", body: input, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  /** Creates a Git-backed service from an installed GitHub App repository and its pinned default or selected branch. */
  async importGitHubAppRepository(input: GitHubAppImportInput): Promise<GitHubAppImport> {
    return this.json("/github-app/import", { method: "POST", body: input, idempotencyKey: randomUUID(), browserOrigin: true });
  }
  async disconnectGitConnection(id: string): Promise<void> {
    const response = await this.request(`/git/connections/${encodeURIComponent(id)}/disconnect`, { method: "POST", body: {}, idempotencyKey: randomUUID() });
    if (!response.ok) await this.throwFor(response);
  }
  /** Limits push-triggered deployments to explicit repository paths. An empty list watches every push. */
  async setGitWatchPaths(id: string, watchPaths: readonly string[]): Promise<GitConnection> {
    return this.json(`/git/connections/${encodeURIComponent(id)}/watch-paths`, { method: "POST", body: { watchPaths: [...watchPaths] }, idempotencyKey: randomUUID() });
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
    validatePlatformRoute(domain, action);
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
  async createGroup(environmentId: string, input: { name: string; expiresAt?: number; pinned?: boolean; maxResources?: number }): Promise<PlatformGroup> {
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
      appTools: make("app-tools"), scale: make("scale"), plugins: make("plugins"), mcp: make("mcp"),
      s3: make("s3"), access: make("access"), rateLimits: make("rate-limits"), httpCache: make("http-cache"),
      streams: make("streams"), pipelines: make("pipelines"), analytics: make("analytics"), secrets: make("secrets"), flags: make("flags"),
      aiGateway: make("ai-gateway"), vectors: make("vectors"), images: make("images"), browser: make("browser"),
    };
  }
  /** Named helpers for the bounded P2 platform APIs. Writes keep approval
   * explicit by returning PlatformApprovalRequired in protected environments. */
  platformResources(scope: PlatformScope): PlatformResources {
    if (!scope.environmentId) throw new Error("Platform scope needs an environment ID");
    const input = (value: Record<string, unknown>) => ({ ...value, ...scope }) as PlatformRequest;
    return {
      sessions: {
        sandbox: (value) => this.platform<SandboxRunResult>("sessions", "sandbox", input({ ...value, command: [...value.command], artifacts: [...(value.artifacts ?? [])] })),
        preview: (value) => this.platform<SessionPreview>("sessions", "preview", input({ ...value, paths: [...value.paths] })),
        files: (value) => this.platform("sessions", "files", input(value)),
        usage: (value = {}) => this.platform("usage", "list", input(value)),
        usageReport: (value = {}) => this.platform("usage", "report", input(value)),
        usageRuns: (value = {}) => this.platform("usage", "runs", input(value)),
      },
      databases: {
        createTable: (value) => this.platform("databases", "createTable", input({ ...value, indexes: value.indexes === undefined ? undefined : [...value.indexes] })),
        putRow: (value) => this.platform("databases", "putRow", input(value)),
        queryRows: (value) => this.platform("databases", "queryRows", input(value)),
        transaction: (value) => this.platform("databases", "transaction", input({ ...value, operations: [...value.operations] })),
      },
      documents: {
        createCollection: (value) => this.platform("documents", "createCollection", input({ ...value, indexes: value.indexes === undefined ? undefined : [...value.indexes] })),
        put: (value) => this.platform("documents", "put", input(value)),
        query: (value) => this.platform("documents", "query", input(value)),
        batch: (value) => this.platform("documents", "batch", input({ ...value, operations: [...value.operations] })),
      },
      tools: {
        list: () => this.platform<AppToolDefinition[]>("app-tools", "list", input({})),
        create: (value) => this.platform<AppToolDefinition>("app-tools", "create", input(value)),
        revoke: (value) => this.platform<AppToolDefinition>("app-tools", "revoke", input(value)),
        invoke: (value) => this.platform("app-tools", "invoke", input(value)),
      },
      routePolicies: {
        access: { create: (value) => this.platform("access", "create", input(value)), update: (value) => this.platform("access", "update", input(value)), remove: (value) => this.platform("access", "delete", input(value)), issue: (value) => this.platform("access", "issue", input(value)) },
        rateLimits: { create: (value) => this.platform("rate-limits", "create", input(value)), update: (value) => this.platform("rate-limits", "update", input(value)), remove: (value) => this.platform("rate-limits", "delete", input(value)) },
        httpCache: { create: (value) => this.platform("http-cache", "create", input(value)), update: (value) => this.platform("http-cache", "update", input(value)), purge: (value) => this.platform("http-cache", "purge", input(value)), remove: (value) => this.platform("http-cache", "delete", input(value)) },
      },
      streams: {
        create: (value) => this.platform("streams", "create", input(value)), list: () => this.platform("streams", "list", input({})), publish: (value) => this.platform("streams", "publish", input(value)), subscribe: (value) => this.platform("streams", "subscribe", input(value)), consume: (value) => this.platform("streams", "consume", input(value)), ack: (value) => this.platform("streams", "ack", input(value)), replay: (value) => this.platform("streams", "replay", input(value)), deadLetters: (value) => this.platform("streams", "deadLetters", input(value)),
      },
      pipelines: { create: (value) => this.platform("pipelines", "create", input(value)), list: () => this.platform("pipelines", "list", input({})), get: (value) => this.platform("pipelines", "get", input(value)), run: (value) => this.platform("pipelines", "run", input(value)) },
      analytics: { query: (value = {}) => this.platform("analytics", "query", input(value)) },
      configuration: {
        secrets: { create: (value) => this.platform("secrets", "create", input(value)), rotate: (value) => this.platform("secrets", "rotate", input(value)), revoke: (value) => this.platform("secrets", "revoke", input(value)), list: () => this.platform("secrets", "list", input({})) },
        flags: { create: (value) => this.platform("flags", "create", input({ ...value, targets: value.targets === undefined ? undefined : [...value.targets] })), update: (value) => this.platform("flags", "update", input({ ...value, targets: value.targets === undefined ? undefined : [...value.targets] })), list: () => this.platform("flags", "list", input({})), history: (value) => this.platform("flags", "history", input(value)), remove: (value) => this.platform("flags", "remove", input(value)) },
      },
      ai: {
        configure: (value) => this.platform("ai-gateway", "configure", input(value)), list: () => this.platform("ai-gateway", "list", input({})), setModel: (value) => this.platform("ai-gateway", "setModel", input(value)), invoke: (value) => this.platform("ai-gateway", "invoke", input(value)), usage: (value) => this.platform("ai-gateway", "usage", input(value)), remove: (value) => this.platform("ai-gateway", "delete", input(value)),
        vectors: { create: (value) => this.platform("vectors", "create", input(value)), list: () => this.platform("vectors", "list", input({})), upsert: (value) => this.platform("vectors", "upsert", input({ ...value, vectors: value.vectors.map((vector) => ({ ...vector, values: [...vector.values] })) })), query: (value) => this.platform("vectors", "query", input({ ...value, values: [...value.values] })), remove: (value) => this.platform("vectors", "delete", input({ ...value, keys: value.keys === undefined ? undefined : [...value.keys] })), usage: (value) => this.platform("vectors", "usage", input(value)) },
      },
      s3: { create: (value) => this.platform("s3", "create", input(value)), list: () => this.platform("s3", "list", input({})), get: (value) => this.platform("s3", "get", input(value)), update: (value) => this.platform("s3", "update", input(value)), remove: (value) => this.platform("s3", "deleteResource", input(value)), listObjects: (value) => this.platform("s3", "listObjects", input(value)), versions: (value) => this.platform("s3", "versions", input(value)), presign: (value) => this.platform("s3", "presign", input(value)) },
      media: { image: (value) => this.platform("images", "transform", input(value)), browserCapture: (value) => this.platform("browser", "capture", input(value)), browserPdf: (value) => this.platform("browser", "pdf", input(value)) },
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
    // GitHub App configuration changes have the same browser-origin CSRF
    // requirement as the dashboard. The origin comes from the declared
    // Control URL, never a user-supplied repository or redirect URL.
    if (options.browserOrigin) headers.set("origin", new URL(this.baseUrl).origin);
    return fetch(`${this.baseUrl}${path}`, { method: options.method ?? "GET", headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  }
}

function githubAppRepositories(value: unknown): GitHubAppRepository[] {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray((value as { repositories?: unknown }).repositories))
    throw new Error("Control Plane returned an invalid GitHub App repository list");
  const seen = new Set<string>();
  return (value as { repositories: unknown[] }).repositories.map((item): GitHubAppRepository => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Control Plane returned an invalid GitHub App repository");
    const repository = item as Partial<GitHubAppRepository>;
    const installationId = repository.installationId;
    const repositoryId = repository.repositoryId;
    if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId < 1 || typeof repositoryId !== "number" || !Number.isSafeInteger(repositoryId) || repositoryId < 1 || typeof repository.repository !== "string" || !githubRepositoryPattern.test(repository.repository) || typeof repository.defaultBranch !== "string" || !repository.defaultBranch || repository.defaultBranch.length > 128 || typeof repository.private !== "boolean")
      throw new Error("Control Plane returned an invalid GitHub App repository");
    const identity = `${installationId}:${repositoryId}`;
    if (seen.has(identity)) throw new Error("Control Plane returned duplicate GitHub App repositories");
    seen.add(identity);
    return { installationId, repositoryId, repository: repository.repository, defaultBranch: repository.defaultBranch, private: repository.private };
  });
}

export function isPlatformApprovalRequired(value: unknown): value is PlatformApprovalRequired {
  return Boolean(value && typeof value === "object" && (value as { approvalRequired?: unknown }).approvalRequired === true);
}

function validatePlatformRoute(domain: string, action: string): void {
  if (!platformRoutePattern.test(domain) || !platformRoutePattern.test(action)) throw new Error("Platform route is invalid");
}

function sharedVariableId(id: string): string {
  if (typeof id !== "string" || id.length === 0 || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id)) throw new Error("Knotplane shared-variable scope ID is invalid");
  return encodeURIComponent(id);
}

function observabilityId(value: string, name: string): void {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error(`Observability ${name} is invalid`);
}

function validateObservabilityRelease(input: ObservabilityReleaseInput): void {
  if (!input || typeof input !== "object" || typeof input.version !== "string" || !input.version || input.version.length > 256) throw new Error("Observability release version is invalid");
  for (const [name, value, maximum] of [["environment", input.environment, 128], ["repository", input.repository, 256], ["deployment ID", input.deploymentId, 128], ["native service ID", input.nativeServiceId, 128]] as const)
    if (value !== undefined && (typeof value !== "string" || !value || value.length > maximum)) throw new Error(`Observability release ${name} is invalid`);
  if (input.commitSha !== undefined && !/^[a-f0-9]{40}$/i.test(input.commitSha)) throw new Error("Observability release commit SHA is invalid");
  if (input.repository !== undefined && !githubRepositoryPattern.test(input.repository)) throw new Error("Observability release repository is invalid");
  if (input.pullNumber !== undefined && (!Number.isSafeInteger(input.pullNumber) || input.pullNumber < 1)) throw new Error("Observability release pull number is invalid");
}

function validArgv(command: readonly string[]): boolean {
  if (!Array.isArray(command) || command.length < 1 || command.length > 64) return false;
  let bytes = 0;
  for (const item of command) {
    if (typeof item !== "string" || !item || item.length > 1_024 || item.includes("\0") || item.includes("\n") || item.includes("\r")) return false;
    bytes += item.length;
  }
  return Boolean(command[0]?.trim()) && bytes <= 8_192;
}

async function platformFetch<T>(baseUrl: string, domain: PlatformDomain, action: string, input: PlatformRequest, token: string): Promise<T> {
  validatePlatformRoute(domain, action);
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

export type ServiceDeployment = { image?: string; git?: GitSource; kind?: ServiceKind; port?: number; domains?: string[]; variables?: Record<string, string>; preDeploy?: string[]; command?: string[]; bindings?: Record<string, string>; links?: Record<string, string>; rpc?: RPCContract; rpcBindings?: Readonly<Record<string, RPCBinding>>; limits?: ServiceLimits; volumes?: readonly ServiceVolume[] };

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
    for (const item of Object.values(parsed as Record<string, unknown>)) if (item !== "postgresql" && item !== "valkey" && item !== "mysql" && item !== "mariadb") throw new Error("manifest has an unknown binding type");
    return parsed as Record<string, BindingKind>;
  } catch (error) { throw new Error(`Knotplane binding manifest is invalid: ${error instanceof Error ? error.message : "unknown error"}`); }
}

function validateBindingValue(alias: string, kind: BindingKind, value: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`Knotplane binding ${alias} has an invalid URL`); }
  if (kind === "postgresql" && (url.protocol !== "postgres:" && url.protocol !== "postgresql:")) throw new Error(`Knotplane binding ${alias} must be a PostgreSQL URL`);
  if (kind === "valkey" && (url.protocol !== "redis:" && url.protocol !== "rediss:")) throw new Error(`Knotplane binding ${alias} must be a Valkey URL`);
  if ((kind === "mysql" || kind === "mariadb") && (url.protocol !== "mysql:" && url.protocol !== "mysqls:")) throw new Error(`Knotplane binding ${alias} must be a MySQL-compatible URL`);
}
