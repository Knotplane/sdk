/**
 * Routing is intentionally a small layer over the typed RPC transport. It
 * selects a declared target instance. It never selects a handler or evaluates
 * code supplied by a caller.
 */
export type RpcRoutingKind = "shard" | "route" | "broadcast";

export type RpcRoutingMethod = {
  routing?: readonly RpcRoutingKind[];
  mutation?: boolean;
  timeoutMs?: number;
};

export type RpcRoute =
  | { kind: "direct" }
  | { kind: "shard"; shard: number }
  | { kind: "route"; partitionKey: string }
  | { kind: "broadcast" };

export type RoutedRequest = {
  method: string;
  args: readonly unknown[];
  route: RpcRoute;
  timeoutMs?: number;
};

export type RoutedTransport = (request: RoutedRequest) => Promise<unknown>;

export type RoutedInvoker<Methods extends Record<string, RpcRoutingMethod>> = {
  call<Name extends keyof Methods & string>(method: Name, ...args: unknown[]): Promise<unknown>;
  shard(id: number): RoutedInvoker<Methods>;
  route(partitionKey: string): RoutedInvoker<Methods>;
  broadcast(): RoutedInvoker<Methods>;
};

const forbidden = new Set(["then", "constructor", "prototype", "toString", "valueOf", "shard", "route", "broadcast", "withIdempotencyKey"]);

function methodDefinition<Methods extends Record<string, RpcRoutingMethod>>(
  methods: Methods,
  method: string,
): RpcRoutingMethod {
  if (!/^[a-z][A-Za-z0-9_]{0,62}$/.test(method) || forbidden.has(method))
    throw new Error("RPC method name is invalid");
  const definition = Object.getOwnPropertyDescriptor(methods, method)?.value;
  if (!definition || typeof definition !== "object")
    throw new Error("RPC method is not declared by this binding");
  return definition;
}

function validateRoute(route: RpcRoute): RpcRoute {
  if (route.kind === "direct") return route;
  if (route.kind === "shard") {
    if (!Number.isInteger(route.shard) || route.shard < 0 || route.shard > 65_535)
      throw new Error("RPC shard is invalid");
    return route;
  }
  if (route.kind === "route") {
    if (!/^[0-9]{1,32}$/.test(route.partitionKey))
      throw new Error("RPC route key is invalid");
    return route;
  }
  return route;
}

function assertRouting(definition: RpcRoutingMethod, route: RpcRoute): void {
  if (route.kind === "direct") return;
  if (!definition.routing?.includes(route.kind))
    throw new Error(`RPC method does not allow ${route.kind} routing`);
  if (route.kind === "broadcast" && definition.mutation)
    throw new Error("Mutating RPC methods cannot use broadcast routing");
}

/**
 * Adds explicit target selection to a generated client. The caller still needs
 * an allowed method from its Binding. Selecting a route never grants a method.
 */
export function routedInvoker<Methods extends Record<string, RpcRoutingMethod>>(
  methods: Methods,
  transport: RoutedTransport,
  route: RpcRoute = { kind: "direct" },
): RoutedInvoker<Methods> {
  const selected = validateRoute(route);
  return Object.freeze({
    async call<Name extends keyof Methods & string>(method: Name, ...args: unknown[]): Promise<unknown> {
      const definition = methodDefinition(methods, method);
      assertRouting(definition, selected);
      return transport({ method, args, route: selected, timeoutMs: definition.timeoutMs });
    },
    shard(id: number): RoutedInvoker<Methods> {
      return routedInvoker(methods, transport, { kind: "shard", shard: id });
    },
    route(partitionKey: string): RoutedInvoker<Methods> {
      return routedInvoker(methods, transport, { kind: "route", partitionKey });
    },
    broadcast(): RoutedInvoker<Methods> {
      return routedInvoker(methods, transport, { kind: "broadcast" });
    },
  });
}

/** Discord's shard formula, kept here so the adapter has no discord.js dependency. */
export function shardForDiscordGuild(guildId: string, shardCount: number): number {
  if (!/^[0-9]{1,20}$/.test(guildId)) throw new Error("Discord guild ID is invalid");
  if (!Number.isInteger(shardCount) || shardCount < 1 || shardCount > 65_536)
    throw new Error("Discord shard count is invalid");
  return Number((BigInt(guildId) >> 22n) % BigInt(shardCount));
}
