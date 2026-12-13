import { randomUUID } from "node:crypto";
import { shardForDiscordGuild, type RpcRoute, type RoutedRequest, type RoutedTransport } from "./routing.js";

export type DiscordShard = {
  id: number;
  send(message: unknown): boolean | void;
  on(event: "message", listener: (message: unknown) => void): unknown;
  off?(event: "message", listener: (message: unknown) => void): unknown;
};

export type DiscordShardManager = {
  shards: ReadonlyMap<number, DiscordShard>;
};

export type DiscordRpcHandler = (...args: readonly unknown[]) => unknown | Promise<unknown>;
export type DiscordRpcHandlers = Readonly<Record<string, DiscordRpcHandler>>;

export type DiscordRpcCall = {
  kind: "knotplane.rpc.discord.call";
  id: string;
  method: string;
  args: readonly unknown[];
  deadlineAt: number;
};

export type DiscordRpcResult = {
  kind: "knotplane.rpc.discord.result";
  id: string;
  ok: boolean;
  value?: unknown;
  error?: "invalid" | "unavailable" | "timeout" | "error";
};

export type DiscordRouterOptions = {
  shardCount: number;
  maxBroadcastShards?: number;
  timeoutMs?: number;
  /** Required when more than one shard is running and direct routing is used. */
  defaultShardId?: number;
};

/** Matches the RPC transport's generic broadcast envelope. */
export type DiscordBroadcastResult =
  | { outcome: "ok"; partial: false; results: readonly unknown[] }
  | { outcome: "partial"; partial: true; results: readonly unknown[]; unavailable: number };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const method = /^[a-z][A-Za-z0-9_]{0,62}$/;
const blockedMethods = new Set(["then", "constructor", "prototype", "toString", "valueOf", "shard", "route", "broadcast", "withIdempotencyKey"]);

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeValue(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 1_000 && value.every((item) => safeValue(item, depth + 1));
  if (!plain(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 1_000 && entries.every(([key, item]) => key !== "__proto__" && key !== "constructor" && key !== "prototype" && safeValue(item, depth + 1));
}

function isCall(value: unknown): value is DiscordRpcCall {
  if (!plain(value) || Object.keys(value).some((key) => !["kind", "id", "method", "args", "deadlineAt"].includes(key))) return false;
  return value.kind === "knotplane.rpc.discord.call" && typeof value.id === "string" && uuid.test(value.id)
    && typeof value.method === "string" && method.test(value.method) && !blockedMethods.has(value.method)
    && Array.isArray(value.args) && value.args.length <= 32 && value.args.every((item) => safeValue(item))
    && typeof value.deadlineAt === "number" && Number.isInteger(value.deadlineAt) && value.deadlineAt > 0;
}

function isResult(value: unknown): value is DiscordRpcResult {
  if (!plain(value) || Object.keys(value).some((key) => !["kind", "id", "ok", "value", "error"].includes(key))) return false;
  if (value.kind !== "knotplane.rpc.discord.result" || typeof value.id !== "string" || !uuid.test(value.id) || typeof value.ok !== "boolean") return false;
  if (value.ok) return value.error === undefined && safeValue(value.value);
  return value.value === undefined && ["invalid", "unavailable", "timeout", "error"].includes(String(value.error));
}

function errorResult(id: string, error: NonNullable<DiscordRpcResult["error"]>): DiscordRpcResult {
  return { kind: "knotplane.rpc.discord.result", id, ok: false, error };
}

/**
 * Installs the shard-side IPC endpoint. It only accepts the supplied own
 * handler map. Unknown methods, inherited properties, and arbitrary code are
 * rejected before a handler is reached.
 */
export function installDiscordShardRpc(
  receiver: { on(event: "message", listener: (message: unknown) => void): unknown; off?(event: "message", listener: (message: unknown) => void): unknown; send(message: unknown): boolean | void },
  handlers: DiscordRpcHandlers,
): () => void {
  const declared = Object.freeze({ ...handlers });
  const listener = async (raw: unknown): Promise<void> => {
    if (!isCall(raw)) return;
    if (raw.deadlineAt <= Date.now()) {
      receiver.send(errorResult(raw.id, "timeout"));
      return;
    }
    const handler = Object.getOwnPropertyDescriptor(declared, raw.method)?.value;
    if (typeof handler !== "function") {
      receiver.send(errorResult(raw.id, "invalid"));
      return;
    }
    try {
      const timeout = raw.deadlineAt - Date.now();
      const value = await Promise.race([
        Promise.resolve(handler(...raw.args)),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), timeout)),
      ]);
      if (!safeValue(value)) {
        receiver.send(errorResult(raw.id, "invalid"));
        return;
      }
      receiver.send({ kind: "knotplane.rpc.discord.result", id: raw.id, ok: true, value });
    } catch (error) {
      receiver.send(errorResult(raw.id, error instanceof Error && error.message === "timeout" ? "timeout" : "error"));
    }
  };
  receiver.on("message", listener);
  return () => receiver.off?.("message", listener);
}

/**
 * Manager-side adapter for Discord.js compatible IPC. It never calls eval or
 * broadcastEval. Every call is one named handler message with a correlation ID.
 */
export class DiscordShardRouter {
  private readonly pending = new Map<string, { shard: number; finish: (result: DiscordRpcResult) => void }>();
  private readonly listeners = new Map<number, { shard: DiscordShard; listener: (message: unknown) => void }>();
  private readonly maxBroadcastShards: number;
  private readonly timeoutMs: number;
  private readonly manager: DiscordShardManager;
  private readonly options: DiscordRouterOptions;

  constructor(
    manager: DiscordShardManager,
    options: DiscordRouterOptions,
  ) {
    this.manager = manager;
    this.options = options;
    if (!Number.isInteger(options.shardCount) || options.shardCount < 1 || options.shardCount > 65_536)
      throw new Error("Discord shard count is invalid");
    this.maxBroadcastShards = options.maxBroadcastShards ?? 16;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    if (!Number.isInteger(this.maxBroadcastShards) || this.maxBroadcastShards < 1 || this.maxBroadcastShards > 64)
      throw new Error("Discord max broadcast shard count is invalid");
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 10 || this.timeoutMs > 30_000)
      throw new Error("Discord RPC timeout is invalid");
    for (const [id, shard] of manager.shards) this.attach(id, shard);
  }

  private attach(id: number, shard: DiscordShard): void {
    if (!Number.isInteger(id) || id < 0 || id >= this.options.shardCount)
      throw new Error("Discord manager contains an invalid shard");
    const listener = (message: unknown): void => {
      if (!isResult(message)) return;
      const pending = this.pending.get(message.id);
      if (!pending || pending.shard !== id) return;
      this.pending.delete(message.id);
      pending.finish(message);
    };
    shard.on("message", listener);
    this.listeners.set(id, { shard, listener });
  }

  close(): void {
    for (const { shard, listener } of this.listeners.values()) shard.off?.("message", listener);
    this.listeners.clear();
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.finish(errorResult(id, "unavailable"));
    }
  }

  /** Refresh after a Discord ShardingManager replaces a dead shard process. */
  refresh(): void {
    for (const [id, attached] of this.listeners) {
      const current = this.manager.shards.get(id);
      if (current === attached.shard) continue;
      attached.shard.off?.("message", attached.listener);
      this.listeners.delete(id);
      for (const [requestId, pending] of this.pending) {
        if (pending.shard !== id) continue;
        this.pending.delete(requestId);
        pending.finish(errorResult(requestId, "unavailable"));
      }
    }
    for (const [id, shard] of this.manager.shards) {
      if (!this.listeners.has(id)) this.attach(id, shard);
    }
  }

  async dispatch(request: RoutedRequest): Promise<unknown> {
    if (!method.test(request.method) || blockedMethods.has(request.method) || !Array.isArray(request.args) || request.args.length > 32 || !request.args.every((item) => safeValue(item)))
      throw new Error("Discord RPC request is invalid");
    if (request.route.kind === "broadcast") return this.broadcast(request);
    const shard = this.target(request.route);
    const result = await this.call(shard, request);
    if (!result.ok) throw new Error(`Discord shard RPC ${result.error}`);
    return result.value;
  }

  asTransport(): RoutedTransport {
    return (request) => this.dispatch(request);
  }

  private target(route: Exclude<RpcRoute, { kind: "broadcast" }>): number {
    if (route.kind === "shard") return route.shard;
    if (route.kind === "route") return shardForDiscordGuild(route.partitionKey, this.options.shardCount);
    if (this.options.defaultShardId !== undefined) return this.options.defaultShardId;
    if (this.manager.shards.size === 1) return this.manager.shards.keys().next().value as number;
    throw new Error("Discord direct routing needs an explicit shard or route");
  }

  private call(shardId: number, request: RoutedRequest): Promise<DiscordRpcResult> {
    const shard = this.manager.shards.get(shardId);
    if (!shard) return Promise.resolve(errorResult(randomUUID(), "unavailable"));
    const id = randomUUID();
    const timeout = Math.min(request.timeoutMs ?? this.timeoutMs, this.timeoutMs);
    const call: DiscordRpcCall = {
      kind: "knotplane.rpc.discord.call", id, method: request.method,
      args: request.args, deadlineAt: Date.now() + timeout,
    };
    return new Promise<DiscordRpcResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(errorResult(id, "timeout"));
      }, timeout);
      this.pending.set(id, { shard: shardId, finish: (result) => {
        clearTimeout(timer);
        resolve(result);
      } });
      try {
        const accepted = shard.send(call);
        if (accepted === false) {
          this.pending.delete(id);
          clearTimeout(timer);
          resolve(errorResult(id, "unavailable"));
        }
      } catch {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve(errorResult(id, "unavailable"));
      }
    });
  }

  private async broadcast(request: RoutedRequest): Promise<DiscordBroadcastResult> {
    const shards = [...this.manager.shards.keys()].sort((left, right) => left - right);
    if (!shards.length || shards.length > this.maxBroadcastShards)
      throw new Error("Discord broadcast target count is unavailable or exceeds its limit");
    const settled = await Promise.all(shards.map(async (shard) => ({ shard, result: await this.call(shard, request) })));
    const results: unknown[] = [];
    let unavailable = 0;
    for (const item of settled) {
      if (item.result.ok) results.push(item.result.value);
      else unavailable += 1;
    }
    return unavailable ? { outcome: "partial", partial: true, results, unavailable } : { outcome: "ok", partial: false, results };
  }
}
