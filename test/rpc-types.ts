import { rpcClient, type BroadcastResult, type InferSchema } from "@knotplane/rpc";
const methods = {
  getGuild: { input: ["string"] as const, output: { object: { id: "string", name: "string" } } as const, routing: ["route"] as const },
  getStats: { input: [] as const, output: "number" as const, routing: ["broadcast"] as const },
  save: { input: ["string"] as const, output: "boolean" as const, mutation: true as const, idempotency: "required" as const }
} as const;
const client = rpcClient("BOT", { service: "bot", version: "v1", methods });
const directGuild: Promise<{ id: string; name: string }> = client.getGuild("guild-1");
const guild: Promise<{ id: string; name: string }> = client.route("guild-1").getGuild("guild-1");
const stats: Promise<BroadcastResult<number>> = client.broadcast().getStats();
const saved: Promise<boolean> = client.withIdempotencyKey("one").save("value");
const schema: InferSchema<{ object: { id: "string" } }> = { id: "ok" };
void directGuild; void guild; void stats; void saved; void schema;
// @ts-expect-error Inputs must match the declared schema.
void client.getGuild(1);
// @ts-expect-error broadcast does not expose a non-broadcast method.
void client.broadcast().save("value");
// @ts-expect-error mutable method is only exposed after an idempotency key.
void client.save("value");
