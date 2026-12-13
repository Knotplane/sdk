import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
// Tests the emitted package exactly as application services import it.
import { DiscordShardRouter, installDiscordShardRpc } from "../packages/rpc/dist/discord.js";
import { routedInvoker, shardForDiscordGuild } from "../packages/rpc/dist/routing.js";

function pair(id) {
  const manager = new EventEmitter();
  const child = new EventEmitter();
  manager.id = id;
  child.id = id;
  manager.send = (message) => {
    queueMicrotask(() => child.emit("message", structuredClone(message)));
    return true;
  };
  child.send = (message) => {
    queueMicrotask(() => manager.emit("message", structuredClone(message)));
    return true;
  };
  return { manager, child };
}

function setup() {
  const zero = pair(0);
  const one = pair(1);
  const manager = { shards: new Map([[0, zero.manager], [1, one.manager]]) };
  const releases = [
    installDiscordShardRpc(zero.child, {
      getGuild: async (guildId) => ({ shard: 0, guildId }),
      getStats: () => ({ shard: 0 }),
      hang: () => new Promise(() => undefined),
      badOutput: () => () => undefined,
    }),
    installDiscordShardRpc(one.child, {
      getGuild: async (guildId) => ({ shard: 1, guildId }),
      getStats: () => ({ shard: 1 }),
      hang: () => new Promise(() => undefined),
      badOutput: () => () => undefined,
    }),
  ];
  const router = new DiscordShardRouter(manager, { shardCount: 2, timeoutMs: 50, maxBroadcastShards: 2, defaultShardId: 0 });
  return { zero, one, manager, releases, router };
}

test("Discord adapter routes named read handlers by shard and Guild without eval", async () => {
  const fixture = setup();
  try {
    const methods = {
      getGuild: { routing: ["shard", "route"] },
      getStats: { routing: ["shard", "broadcast"] },
    };
    const client = routedInvoker(methods, fixture.router.asTransport());
    assert.deepEqual(await client.shard(1).call("getGuild", "175928847299117063"), {
      shard: 1, guildId: "175928847299117063",
    });
    const guildId = "175928847299117063";
    const expectedShard = shardForDiscordGuild(guildId, 2);
    assert.deepEqual(await client.route(guildId).call("getGuild", guildId), {
      shard: expectedShard, guildId,
    });
    const stats = await client.broadcast().call("getStats");
    assert.deepEqual(stats, {
      outcome: "ok",
      partial: false,
      results: [{ shard: 0 }, { shard: 1 }],
    });
    await assert.rejects(() => client.broadcast().call("getGuild", guildId), /does not allow broadcast/);
  } finally {
    fixture.router.close();
    fixture.releases.forEach((release) => release());
  }
});

test("Discord adapter ignores wrong IPC, reports partial fan-out, and recovers after a shard replacement", async () => {
  const fixture = setup();
  try {
    fixture.zero.manager.emit("message", {
      kind: "knotplane.rpc.discord.result", id: "00000000-0000-4000-8000-000000000000", ok: true, value: { injected: true },
    });
    const partialPeer = fixture.manager.shards.get(1);
    partialPeer.send = () => false;
    const partial = await fixture.router.dispatch({ method: "getStats", args: [], route: { kind: "broadcast" }, timeoutMs: 30 });
    assert.deepEqual(partial, {
      outcome: "partial",
      partial: true,
      results: [{ shard: 0 }],
      unavailable: 1,
    });
    fixture.manager.shards.delete(1);
    await assert.rejects(
      () => fixture.router.dispatch({ method: "getStats", args: [], route: { kind: "shard", shard: 1 }, timeoutMs: 30 }),
      /unavailable/,
    );
    const replacement = pair(1);
    const release = installDiscordShardRpc(replacement.child, { getStats: () => ({ shard: 1, restarted: true }) });
    fixture.manager.shards.set(1, replacement.manager);
    fixture.router.refresh();
    assert.deepEqual(
      await fixture.router.dispatch({ method: "getStats", args: [], route: { kind: "shard", shard: 1 }, timeoutMs: 30 }),
      { shard: 1, restarted: true },
    );
    release();
  } finally {
    fixture.router.close();
    fixture.releases.forEach((release) => release());
  }
});

test("Discord adapter bounds waits and refuses malformed IPC or unsafe output", async () => {
  const fixture = setup();
  try {
    await assert.rejects(
      () => fixture.router.dispatch({ method: "hang", args: [], route: { kind: "shard", shard: 0 }, timeoutMs: 20 }),
      /timeout/,
    );
    await assert.rejects(
      () => fixture.router.dispatch({ method: "badOutput", args: [], route: { kind: "shard", shard: 0 }, timeoutMs: 20 }),
      /invalid/,
    );
    await assert.rejects(
      () => fixture.router.dispatch({ method: "constructor", args: [], route: { kind: "shard", shard: 0 }, timeoutMs: 20 }),
      /invalid/,
    );
    fixture.zero.child.emit("message", { kind: "knotplane.rpc.discord.call", method: "getStats", args: [] });
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    fixture.router.close();
    fixture.releases.forEach((release) => release());
  }
});
