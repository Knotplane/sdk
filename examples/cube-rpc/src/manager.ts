import { DiscordShardRouter, type DiscordShardManager } from "@knotplane/rpc/discord";
import type { RpcRoute } from "@knotplane/rpc/routing";

export type CubeRoutedCall = {
  method: string;
  args: readonly unknown[];
  route: RpcRoute;
  timeoutMs?: number;
};

/**
 * Adapts Discord.js ShardingManager#shards (a Map of Shard objects) to the
 * Knotplane receiver. Invoke `refresh()` after the manager replaces a shard.
 */
export function createCubeShardRouter(manager: DiscordShardManager, shardCount: number) {
  const router = new DiscordShardRouter(manager, {
    shardCount,
    maxBroadcastShards: 16,
    timeoutMs: 1_500,
  });
  return {
    dispatch(call: CubeRoutedCall): Promise<unknown> {
      return router.dispatch(call);
    },
    refresh(): void {
      router.refresh();
    },
    close(): void {
      router.close();
    },
  };
}
