import { drizzle as nodePostgresDrizzle } from "drizzle-orm/node-postgres";
import type { DrizzleConfig } from "drizzle-orm/utils";
import { postgres } from "@knotplane/sdk";

export function createDrizzle<Schema extends Record<string, unknown> = Record<string, never>>(url: string, config: DrizzleConfig<Schema> = {}) {
  return nodePostgresDrizzle(postgres(url), config);
}

export const drizzle = createDrizzle;
