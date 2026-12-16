import { bindings, ControlClient, privateService } from "@knotplane/sdk";
import type { ChangeRequest, ProjectState } from "@knotplane/core";
import { rpcClient, type RPCContract } from "@knotplane/rpc";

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

declare const control: ControlClient;
const p2Scope = control.platformResources({ environmentId: "environment", groupId: "group" });
void p2Scope.streams.ack({ streamId: "stream", subscriberId: "subscriber", sequence: 1 });
void p2Scope.streams.replay({ streamId: "stream", subscriberId: "subscriber", fromSequence: 1 });
void p2Scope.ai.setModel({ bindingId: "binding", model: "gpt-4.1-mini" });
void p2Scope.ai.vectors.query({ indexId: "vectors", namespace: "tenant", values: [1, 0], topK: 2 });
const configBindings = control.capabilityClient({ token: "kp_cap_abcdefghijklmnopqrst", audience: "service:11111111-1111-4111-8111-111111111111", environmentId: "environment", groupId: "group" }).serviceBindings();
void configBindings.flags.evaluate({ name: "launch", subject: "user" });
void configBindings.secrets.read({ name: "API_KEY" });

// Equivalent to a generated caller Binding: it has only the declared methods,
// and preserves argument and output types without containing any runtime key.
const botContract = {
  getGuild: { input: ["string"], output: { nullable: { object: { id: "string", name: "string" } } }, routing: ["route"] },
  getStats: { input: [], output: { object: { guilds: "number" } }, routing: ["shard", "broadcast"] },
} as const satisfies RPCContract;
const bot = rpcClient("BOT", { service: "bot", version: "v1", methods: botContract } as const);
const guild = bot.getGuild("123");
const stats = bot.shard(2).getStats();
const broadcastStats = bot.broadcast().getStats();
void guild;
void stats;
void broadcastStats;

// @ts-expect-error Generated bindings never surface methods that were not allowed.
void bot.deleteGuild;

// @ts-expect-error Binding aliases are exact and unknown aliases are rejected.
void env.MISSING;
