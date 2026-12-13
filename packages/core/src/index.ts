export type ResourceType = "postgresql" | "valkey";
export type ServiceKind = "web" | "bot";
export type DesiredState = "running" | "stopped";
export type OperationState = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export type ResourceDefinition = { type: ResourceType; name?: string };
export type ServiceLimits = { cpu?: number; memoryMB?: number; pids?: number };
export type GitSource = { url: string; ref?: string; subdirectory?: string };
export type ServiceBinding = string | { service: string };
/** Declarative, versioned RPC schemas. The Control Plane validates this shape
 * again; these types keep configuration and generated clients in agreement. */
export type RPCSchema =
  | "string" | "number" | "boolean" | "null"
  | { object: Readonly<Record<string, RPCSchema>> }
  | { array: RPCSchema }
  | { nullable: RPCSchema };
export type RPCMethod = {
  input: readonly RPCSchema[];
  output: RPCSchema;
  timeoutMs?: number;
  maxConcurrent?: number;
  mutation?: boolean;
  idempotency?: "required";
  routing?: readonly ("shard" | "route" | "broadcast")[];
};
export type RPCContract = { port: number; versions: Readonly<Record<string, Readonly<Record<string, RPCMethod>>>> };
export type RPCBinding = { service: string; version: string; methods: readonly string[] };
export type ServiceDefinition<Bindings extends object = Record<string, ServiceBinding>> = {
  kind?: ServiceKind;
  image?: string;
  git?: GitSource;
  port?: number;
  domains?: string[];
  bindings?: Bindings;
  rpc?: RPCContract;
  rpcBindings?: Readonly<Record<string, RPCBinding>>;
  variables?: Record<string, string>;
  /** A command run as an argv array before a new service revision is started. */
  preDeploy?: string[];
  limits?: ServiceLimits;
};
export type ProjectDefinition<
  Resources extends Record<string, ResourceDefinition> = Record<string, ResourceDefinition>,
  Services extends Record<string, ServiceDefinition> = Record<string, ServiceDefinition>
> = { name: string; environment?: string; resources?: Resources; services: Services };
export type BindingKind = ResourceType;
export type BindingManifest = Record<string, BindingKind>;
export type BindingValues<Manifest extends BindingManifest> = { readonly [Key in keyof Manifest]: string };
export type ProjectState = {
  agentOnline: boolean;
  projects: Array<{ id: string; name: string }>;
  environments: Array<Environment>;
  resources: Array<{ id: string; environmentId: string; name: string; type: ResourceType; state: string; lastError: string | null }>;
  services: Array<{ id: string; environmentId: string; name: string; image?: string; kind?: ServiceKind; bindings?: Record<string, string>; rpc?: RPCContract; rpcBindings?: Readonly<Record<string, RPCBinding>>; limits?: ServiceLimits; desired: DesiredState; state: string; containerId: string | null; lastError: string | null; operationId: string | null }>;
  changes?: Change[];
  gitConnections?: GitConnection[];
};

export type Environment = {
  id: string;
  projectId: string;
  name: string;
  protected?: boolean;
  preview?: boolean;
  sourceEnvironmentId?: string | null;
  expiresAt?: number | null;
  closedAt?: number | null;
};

export type ChangeStatus = "awaiting_approval" | "validated" | "approved" | "applying" | "applied" | "partially_failed" | "discarded" | "rejected";
export type ChangeAction = "create" | "update" | "noop" | "retain" | "start" | "stop" | "rollback" | "restart";
export type ChangeItem = { kind: "resource" | "service"; name: string; action: ChangeAction; status: string; fields?: string[]; error?: string; operationId?: string };
export type Change = { id: string; environmentId: string; sourceEnvironmentId?: string; status: ChangeStatus; baseRevision: string; specHash: string; expiresAt: number; items: ChangeItem[] };
export type ChangeResource = { name: string; type: ResourceType };
export type ChangeService = { name: string; image?: string; git?: GitSource; kind?: ServiceKind; port?: number; domains?: string[]; variables?: Record<string, string>; preDeploy?: string[]; bindings?: Record<string, string>; links?: Record<string, string>; rpc?: RPCContract; rpcBindings?: Readonly<Record<string, RPCBinding>>; limits?: ServiceLimits };
export type ChangeRequest = { environmentId: string; sourceEnvironmentId?: string; resources?: ChangeResource[]; services?: ChangeService[]; actions?: Array<{ serviceId: string; action: "start" | "stop" | "rollback" | "restart" }> };
/** Explicit logical names to copy through the dedicated selected-sync endpoint. */
export type EnvironmentSyncSelection = { services: readonly string[]; resources: readonly string[] };
export type GitConnection = { id: string; serviceId: string; repositoryId: number; repository: string; branch: string; autoDeploy: boolean; previews: boolean; /** Limits push deployments to these exact paths or their descendants. Omitted or empty watches every push. */ watchPaths?: string[]; /** Present when the connection is owned by the instance GitHub App. */ installationId?: number; webhookPath: string; lastEvent?: string; lastStatus?: string; lastSha?: string; lastChangeId?: string; lastError?: string };
export type Operation = { id: string; serviceId?: string; resourceId?: string; state: OperationState; error: string | null };
