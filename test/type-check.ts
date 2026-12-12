import { bindings, privateService } from "@knotplane/sdk";
import type { ChangeRequest, ProjectState } from "@knotplane/core";

const env = bindings({ DB: "postgresql", CACHE: "valkey" } as const, {
  KNOTPLANE_BINDINGS: JSON.stringify({ DB: "postgresql", CACHE: "valkey" }),
  DB: "postgresql://app:password@db:5432/app",
  CACHE: "redis://cache:6379"
});

const databaseUrl: string = env.DB;
const cacheUrl: string = env.CACHE;
void databaseUrl;
void cacheUrl;

const privateServices = Object.freeze({
  "1backend": privateService("1backend", 3000),
  "backend-api": privateService("backend-api", 3000)
} as const);
const digitNamedBackend = privateServices["1backend"];
void digitNamedBackend;

const restartChange: ChangeRequest = { environmentId: "environment", actions: [{ serviceId: "service", action: "restart" }] };
void restartChange;

const preDeployProject = {
  name: "deploy-hooks",
  services: { api: { kind: "web", image: "api:local", port: 3000, preDeploy: ["node", "migrate.mjs"] } }
} as const;
void preDeployProject;

declare const state: ProjectState;
const memoryLimit: number | undefined = state.services[0]?.limits?.memoryMB;
void memoryLimit;

// @ts-expect-error Binding aliases are exact and unknown aliases are rejected.
void env.MISSING;
