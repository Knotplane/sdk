/**
 * SQLite adapter for a local application-owned SQLite file. Knotplane Micro
 * Databases intentionally use the Platform API and never expose a filesystem
 * path, so this adapter is for an explicitly supplied SQLite binding only.
 */
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { DrizzleConfig } from "drizzle-orm/utils";

export type SqliteDrizzleConfig<Schema extends Record<string, unknown> = Record<string, never>> = DrizzleConfig<Schema>;
export type SqliteDrizzleFactory = <Schema extends Record<string, unknown> = Record<string, never>>(
  connection: string,
  config?: SqliteDrizzleConfig<Schema>,
) => BetterSQLite3Database<Schema>;

function requireSqlitePath(value: string): void {
  if (!value || value.includes("\0") || value.startsWith("file:") || value.includes("://"))
    throw new Error("Knotplane SQLite Drizzle needs an application-owned file path, not a URL");
}

/** Uses the application's optional `better-sqlite3` dependency on demand. */
export async function createSqliteDrizzle<Schema extends Record<string, unknown> = Record<string, never>>(
  path: string,
  config: SqliteDrizzleConfig<Schema> = {} as SqliteDrizzleConfig<Schema>,
): Promise<BetterSQLite3Database<Schema>> {
  requireSqlitePath(path);
  try {
    const module = await import("drizzle-orm/better-sqlite3" as string) as { drizzle?: SqliteDrizzleFactory };
    if (typeof module.drizzle !== "function") throw new Error("missing drizzle factory");
    return module.drizzle<Schema>(path, config);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown driver error";
    throw new Error(`SQLite Drizzle requires application dependency better-sqlite3: ${message}`);
  }
}

export const drizzle = createSqliteDrizzle;
