/**
 * MySQL/MariaDB adapter. `mysql2` is intentionally a peer dependency: an
 * application chooses the driver version and keeps its credentials in its own
 * runtime binding. This package never reads a Knotplane owner session.
 */
import type { MySql2Database, MySql2DrizzleConfig } from "drizzle-orm/mysql2";

/** Matches Drizzle's mysql2 config, including `schema` and `mode`. */
export type MySqlDrizzleConfig<Schema extends Record<string, unknown> = Record<string, never>> = MySql2DrizzleConfig<Schema>;
export type MySqlDrizzleFactory = <Schema extends Record<string, unknown> = Record<string, never>>(
  connection: string,
  config?: MySqlDrizzleConfig<Schema>,
) => MySql2Database<Schema>;

function requireMySqlUrl(value: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Knotplane MySQL binding must be a mysql:// or mysqls:// URL"); }
  if ((url.protocol !== "mysql:" && url.protocol !== "mysqls:") || !url.hostname || !url.pathname || url.pathname === "/")
    throw new Error("Knotplane MySQL binding must be a mysql:// or mysqls:// URL with a database name");
}

/**
 * Creates a Drizzle MySQL database using the application's `mysql2` peer.
 * It is asynchronous so importing `@knotplane/drizzle/mysql` does not load a
 * database driver in browser bundles or in projects that do not use MySQL.
 */
export async function createMySqlDrizzle<Schema extends Record<string, unknown> = Record<string, never>>(
  url: string,
  config: MySqlDrizzleConfig<Schema> = {} as MySqlDrizzleConfig<Schema>,
): Promise<MySql2Database<Schema>> {
  requireMySqlUrl(url);
  try {
    const module = await import("drizzle-orm/mysql2" as string) as { drizzle?: MySqlDrizzleFactory };
    if (typeof module.drizzle !== "function") throw new Error("missing drizzle factory");
    return module.drizzle<Schema>(url, config);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown driver error";
    throw new Error(`MySQL Drizzle requires application dependency mysql2: ${message}`);
  }
}

export const drizzle = createMySqlDrizzle;
