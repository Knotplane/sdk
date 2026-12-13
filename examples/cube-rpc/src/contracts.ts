import type { RPCContract } from "@knotplane/rpc";

/**
 * This is the deliberately small first contract for Cube.  The service does
 * not expose a generic shard command or a mutable Guild operation.
 */
export const cubeContract = {
  getGuild: {
    input: ["string"],
    output: {
      nullable: {
        object: {
          id: "string",
          name: "string",
          memberCount: "number",
        },
      },
    },
    timeoutMs: 1_500,
    maxConcurrent: 16,
    routing: ["shard", "route"],
  },
  getStats: {
    input: [],
    output: {
      object: {
        guilds: "number",
        ping: "number",
      },
    },
    timeoutMs: 750,
    maxConcurrent: 8,
    routing: ["shard", "broadcast"],
  },
} as const satisfies RPCContract;
