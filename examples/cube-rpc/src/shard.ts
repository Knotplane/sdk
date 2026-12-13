import { defineRPC } from "@knotplane/rpc";
import { installDiscordShardRpc, type DiscordRpcHandlers } from "@knotplane/rpc/discord";

type Guild = { id: string; name: string; memberCount: number };

/** The narrow Discord.js surface this example needs; no Discord dependency is bundled. */
export type CubeDiscordClient = {
  guilds: { cache: { get(guildId: string): Guild | undefined; size: number } };
  ws: { ping: number };
};

function requiredGuildId(args: readonly unknown[]): string {
  if (args.length !== 1 || typeof args[0] !== "string") throw new Error("getGuild requires one Guild ID string");
  return args[0];
}

function noArguments(method: string, args: readonly unknown[]): void {
  if (args.length !== 0) throw new Error(`${method} does not accept arguments`);
}

export function cubeShardHandlers(client: CubeDiscordClient): DiscordRpcHandlers {
  return defineRPC({
    getGuild(...args: readonly unknown[]) {
      const guildId = requiredGuildId(args);
      const guild = client.guilds.cache.get(guildId);
      return guild ? { id: guild.id, name: guild.name, memberCount: guild.memberCount } : null;
    },
    getStats(...args: readonly unknown[]) {
      noArguments("getStats", args);
      return { guilds: client.guilds.cache.size, ping: client.ws.ping };
    },
  });
}

/**
 * Call after Discord has initialised the client inside every shard process.
 * The Process adapter only passes structured, named IPC messages to the
 * allowlisted handlers above; there is no `eval` or `broadcastEval` path.
 */
export function installCubeShardRPC(client: CubeDiscordClient): () => void {
  if (typeof process.send !== "function") throw new Error("Cube RPC requires a ShardingManager child process");
  return installDiscordShardRpc({
    on: (event, listener) => process.on(event, listener),
    off: (event, listener) => process.off(event, listener),
    send: (message) => process.send!(message),
  }, cubeShardHandlers(client));
}
