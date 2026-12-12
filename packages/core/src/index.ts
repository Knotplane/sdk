export type ResourceType = "postgresql" | "valkey";
export type ServiceKind = "web" | "bot";
export type DesiredState = "running" | "stopped";
export type OperationState = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export type ResourceDefinition = { type: ResourceType; name?: string };
export type ServiceLimits = { cpu?: number; memoryMB?: number; pids?: number };
export type GitSource = { url: string; ref?: string; subdirectory?: string };
export type ServiceDefinition<Bindings extends object = Record<string, string>> = {
  kind?: ServiceKind;
  image?: string;
  git?: GitSource;
  port?: number;
  domains?: string[];
  bindings?: Bindings;
  variables?: Record<string, string>;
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
  environments: Array<{ id: string; projectId: string; name: string }>;
  resources: Array<{ id: string; environmentId: string; name: string; type: ResourceType; state: string; lastError: string | null }>;
  services: Array<{ id: string; environmentId: string; name: string; image?: string; kind?: ServiceKind; bindings?: Record<string, string>; limits?: ServiceLimits; desired: DesiredState; state: string; containerId: string | null; lastError: string | null; operationId: string | null }>;
};
export type Operation = { id: string; serviceId?: string; resourceId?: string; state: OperationState; error: string | null };
