# Cube service RPC

This read-only example replaces the old Cube pattern of an HTTP endpoint plus
`broadcastEval`. It keeps Discord IPC private and publishes only two named
functions: `getGuild` and `getStats`.

`src/shard.ts` is loaded in each Discord.js shard after its client is ready.
It accepts a fixed, validated IPC envelope and calls only the two handler
functions in `cubeShardHandlers`. It never evaluates text received through
IPC.

The manager process creates `createCubeShardRouter(manager, shardCount)` from
its `ShardingManager`. Give its `dispatch` function to the Knotplane RPC
receiver's routing hook, then call `refresh()` when Discord replaces a shard.
The hook receives the already authenticated, contract-validated request and
forwards `method`, `args`, `route`, and `timeoutMs`:

```ts
const shards = createCubeShardRouter(discordShardingManager, shardCount);
await serveRPC({}, { version: "v1", router: shards.dispatch });
```

The `router` hook is an adapter boundary: the receiver must still authenticate
the calling service, enforce the declared method allowlist, and validate input
and output. No public port, API key, or direct shard IP is required for a
caller. The caller uses its generated Binding only:

```ts
const guild = await env.BOT.route(guildId).getGuild(guildId);
const stats = await env.BOT.broadcast().getStats();
```

`getGuild` can use an explicit `.shard(index)` or `.route(guildId)`. Only the
declared read-only `getStats` permits broadcast; it is capped at 16 shard
targets and returns an explicit partial result when a shard is restarting.
