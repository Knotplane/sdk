# Service RPC

`@knotplane/rpc` adds a declared, same-Environment RPC Service Binding. It is
separate from Resource Bindings, `services.ALIAS.fetch()`, and unrestricted
private DNS. Only the version and methods named in `rpcBindings` are generated
for a caller.

```ts
import { defineProject } from "@knotplane/config";

export default defineProject({
  name: "guild-app",
  services: {
    bot: {
      image: "guild-bot:local",
      rpc: {
        port: 3100,
        versions: {
          v1: {
            getGuild: {
              input: ["string"],
              output: { nullable: { object: { id: "string", name: "string" } } },
              routing: ["route"],
            },
            getStats: {
              input: [],
              output: { object: { guilds: "number" } },
              routing: ["shard", "broadcast"],
            },
          },
        },
      },
    },
    api: {
      kind: "web", image: "guild-api:local", port: 3000,
      rpcBindings: { BOT: { service: "bot", version: "v1", methods: ["getGuild", "getStats"] } },
    },
  },
});
```

Generate the caller file after `plan` or `deploy`.

```sh
knotplane plan knotplane.config.json
knotplane deploy knotplane.config.json
knotplane generate knotplane.config.json --service api --out knotplane.generated.ts
```

The generated file calls `rpcClient("BOT", { service, version, methods })`; it
contains no key, private URL, owner credential, or `KNOTPLANE_RPC` value.

```ts
import { env } from "./knotplane.generated.js";

const guild = await env.BOT.getGuild("123");
const perShard = await env.BOT.shard(2).getStats();
const routed = await env.BOT.route("123").getGuild("123");
const all = await env.BOT.broadcast().getStats();
```

`shard`, `route`, and `broadcast` only expose methods that declare that routing
mode. Mutating methods require `idempotency: "required"`, must use
`withIdempotencyKey()`, and cannot broadcast. The receiver validates inputs and
outputs, checks the service identity and method grant, applies timeout and
concurrency limits, and emits signed metadata-only audit records.

Use the service RPC API for a focused update or removal; it creates a normal
Change and never applies one directly.

```sh
knotplane rpc plan api --environment production \
  --data '{"rpcBindings":{"BOT":{"service":"bot","version":"v1","methods":["getGuild"]}}}'
knotplane changes approve CHANGE_ID
knotplane changes apply CHANGE_ID

# Explicit null removes only the selected declaration.
knotplane rpc plan api --environment production --data '{"rpcBindings":null}'
knotplane rpc usage bot --environment production
```

The service owner remains responsible for user-level authorization (for
example, whether a logged-in user may access a Guild). RPC authorization only
authorizes one service to invoke one declared method.
