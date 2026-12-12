import { bindings } from "@knotplane/sdk";
import type { ProjectState } from "@knotplane/core";

const env = bindings({ DB: "postgresql", CACHE: "valkey" } as const, {
  KNOTPLANE_BINDINGS: JSON.stringify({ DB: "postgresql", CACHE: "valkey" }),
  DB: "postgresql://app:password@db:5432/app",
  CACHE: "redis://cache:6379"
});

const databaseUrl: string = env.DB;
const cacheUrl: string = env.CACHE;
void databaseUrl;
void cacheUrl;

declare const state: ProjectState;
const memoryLimit: number | undefined = state.services[0]?.limits?.memoryMB;
void memoryLimit;

// @ts-expect-error Binding aliases are exact and unknown aliases are rejected.
void env.MISSING;
