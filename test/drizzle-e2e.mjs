/**
 * Opt-in adapter proof for real Drizzle migration and transaction behavior.
 * Every database is disposable. Docker publishes only loopback random ports,
 * and cleanup removes only the UUID-qualified containers created here.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { sql } from "drizzle-orm";
import { int, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { pgTable, integer as pgInteger, text as pgText } from "drizzle-orm/pg-core";
import { integer as sqliteInteger, sqliteTable, text as sqliteText } from "drizzle-orm/sqlite-core";
import { migrate as migrateMySql } from "drizzle-orm/mysql2/migrator";
import { migrate as migratePostgres } from "drizzle-orm/node-postgres/migrator";
import { migrate as migrateSqlite } from "drizzle-orm/better-sqlite3/migrator";
import { createMySqlDrizzle } from "../packages/drizzle/dist/mysql.js";
import { createDrizzle } from "../packages/drizzle/dist/postgres.js";
import { createSqliteDrizzle } from "../packages/drizzle/dist/sqlite.js";

const command = promisify(execFile);
const enabled = process.env.KNOTPLANE_E2E_DRIZZLE === "1";
const timeoutMs = 90_000;
const runId = randomUUID().replaceAll("-", "");
const prefix = `knotplane-drizzle-e2e-${runId}`;
const createdContainers = new Set();

const postgresProbe = pgTable("drizzle_probe", {
  id: pgInteger("id").primaryKey(),
  name: pgText("name").notNull(),
});
const mysqlProbe = mysqlTable("drizzle_probe", {
  id: int("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
});
const sqliteProbe = sqliteTable("drizzle_probe", {
  id: sqliteInteger("id").primaryKey(),
  name: sqliteText("name").notNull(),
});

function e2eOnly() {
  if (!enabled) throw new Error("KNOTPLANE_E2E_DRIZZLE=1 is required");
}

async function docker(args) {
  return command("docker", args, { timeout: timeoutMs, maxBuffer: 128 * 1024 });
}

async function startContainer(name, image, environment, port) {
  e2eOnly();
  if (!name.startsWith(prefix + "-")) throw new Error("refusing non-test Docker container");
  await docker([
    "run", "--detach", "--rm", "--name", name,
    "--label", "io.knotplane.e2e=drizzle",
    "--label", "io.knotplane.e2e-run=" + runId,
    "--publish", "127.0.0.1::" + port,
    ...environment.flatMap(([key, value]) => ["--env", key + "=" + value]),
    image,
  ]);
  createdContainers.add(name);
  const { stdout } = await docker(["port", name, String(port) + "/tcp"]);
  const match = stdout.trim().match(/^127\.0\.0\.1:(\d+)$/m);
  if (!match) throw new Error("test database did not receive a loopback port");
  return Number(match[1]);
}

async function removeContainer(name) {
  if (!createdContainers.has(name)) return;
  const inspected = await docker([
    "inspect", "--format", '{{index .Config.Labels "io.knotplane.e2e-run"}}', name,
  ]).catch(() => undefined);
  if (inspected?.stdout.trim() === runId) await docker(["rm", "--force", name]).catch(() => undefined);
}

async function closeAsyncDriver(database) {
  const close = database?.$client?.end;
  if (typeof close !== "function") return;
  try {
    await close.call(database.$client);
  } catch {
    // Cleanup must continue even when a client has already failed or closed.
  }
}

async function waitFor(label, action) {
  const deadline = Date.now() + timeoutMs;
  let error;
  while (Date.now() < deadline) {
    try { return await action(); } catch (reason) { error = reason; }
    await new Promise((done) => setTimeout(done, 500));
  }
  const reason = error instanceof Error
    ? [error.message, error.cause instanceof Error ? error.cause.message : ""].filter(Boolean).join(": ")
    : "unknown failure";
  throw new Error(`${label} did not become ready: ${reason}`);
}

async function migrationDirectory(directory, dialect) {
  const migrations = join(directory, dialect);
  await mkdir(join(migrations, "meta"), { recursive: true });
  await writeFile(join(migrations, "meta", "_journal.json"), JSON.stringify({
    version: "7",
    dialect,
    entries: [{ idx: 0, version: "7", when: 1, tag: "0000_drizzle_probe", breakpoints: true }],
  }), "utf8");
  const definition = dialect === "postgresql"
    ? "CREATE TABLE drizzle_probe (id integer PRIMARY KEY, name text NOT NULL);"
    : dialect === "mysql"
    ? "CREATE TABLE drizzle_probe (id integer PRIMARY KEY, name varchar(255) NOT NULL);"
    : "CREATE TABLE drizzle_probe (id integer PRIMARY KEY, name text NOT NULL);";
  await writeFile(join(migrations, "0000_drizzle_probe.sql"), `${definition}\n`, "utf8");
  return migrations;
}

async function verifyAsyncDatabase(label, database, table) {
  await database.transaction(async (transaction) => {
    await transaction.insert(table).values({ id: 1, name: `${label}-committed` });
  });
  await assert.rejects(
    database.transaction(async (transaction) => {
      await transaction.insert(table).values({ id: 2, name: `${label}-rolled-back` });
      throw new Error(`${label}-rollback`);
    }),
    new RegExp(`${label}-rollback`),
  );
  const rows = await database.select().from(table).orderBy(table.id);
  assert.deepEqual(rows, [{ id: 1, name: `${label}-committed` }]);
}

function verifySqliteDatabase(database) {
  database.transaction((transaction) => {
    transaction.insert(sqliteProbe).values({ id: 1, name: "sqlite-committed" }).run();
  });
  assert.throws(
    () => database.transaction((transaction) => {
      transaction.insert(sqliteProbe).values({ id: 2, name: "sqlite-rolled-back" }).run();
      throw new Error("sqlite-rollback");
    }),
    /sqlite-rollback/,
  );
  assert.deepEqual(database.select().from(sqliteProbe).orderBy(sqliteProbe.id).all(), [
    { id: 1, name: "sqlite-committed" },
  ]);
}

test("Drizzle adapters migrate, commit, roll back, and read isolated databases", { skip: !enabled, timeout: timeoutMs + 20_000 }, async () => {
  e2eOnly();
  const directory = await mkdtemp(join(tmpdir(), "knotplane-drizzle-e2e-"));
  const postgresql = `${prefix}-postgres`;
  const mysql = `${prefix}-mysql`;
  const mariadb = `${prefix}-mariadb`;
  let postgres;
  let mysqlDb;
  let mariaDb;
  let sqliteDb;
  try {
    const [postgresMigrations, mysqlMigrations, sqliteMigrations] = await Promise.all([
      migrationDirectory(directory, "postgresql"),
      migrationDirectory(directory, "mysql"),
      migrationDirectory(directory, "sqlite"),
    ]);
    const postgresPort = await startContainer(postgresql, "postgres:16-alpine", [
      ["POSTGRES_USER", "drizzle"], ["POSTGRES_PASSWORD", "drizzle-test-password"], ["POSTGRES_DB", "drizzle"],
    ], 5432);
    const mysqlPort = await startContainer(mysql, "mysql:8.4", [
      ["MYSQL_DATABASE", "drizzle"], ["MYSQL_USER", "drizzle"], ["MYSQL_PASSWORD", "drizzle-test-password"], ["MYSQL_ROOT_PASSWORD", "drizzle-root-password"],
    ], 3306);
    const mariaPort = await startContainer(mariadb, "mariadb:11.4", [
      ["MARIADB_DATABASE", "drizzle"], ["MARIADB_USER", "drizzle"], ["MARIADB_PASSWORD", "drizzle-test-password"], ["MARIADB_ROOT_PASSWORD", "drizzle-root-password"],
    ], 3306);

    const postgresUrl = `postgresql://drizzle:drizzle-test-password@127.0.0.1:${postgresPort}/drizzle`;
    // MySQL 8 defaults to caching_sha2_password. This disposable no-TLS
    // container is loopback-only, so enabling key retrieval is contained to
    // this test; production bindings should use TLS instead.
    const mysqlUrl = `mysql://drizzle:drizzle-test-password@127.0.0.1:${mysqlPort}/drizzle?allowPublicKeyRetrieval=true`;
    const mariaUrl = `mysql://drizzle:drizzle-test-password@127.0.0.1:${mariaPort}/drizzle`;
    postgres = createDrizzle(postgresUrl);
    mysqlDb = await createMySqlDrizzle(mysqlUrl);
    mariaDb = await createMySqlDrizzle(mariaUrl);
    const sqlitePath = join(directory, "drizzle.sqlite");
    sqliteDb = await createSqliteDrizzle(sqlitePath);

    await waitFor("PostgreSQL", () => postgres.execute(sql`select 1`));
    await waitFor("MySQL", () => mysqlDb.execute(sql`select 1`));
    await waitFor("MariaDB", () => mariaDb.execute(sql`select 1`));

    await migratePostgres(postgres, { migrationsFolder: postgresMigrations });
    await migrateMySql(mysqlDb, { migrationsFolder: mysqlMigrations });
    await migrateMySql(mariaDb, { migrationsFolder: mysqlMigrations });
    migrateSqlite(sqliteDb, { migrationsFolder: sqliteMigrations });

    await verifyAsyncDatabase("postgres", postgres, postgresProbe);
    await verifyAsyncDatabase("mysql", mysqlDb, mysqlProbe);
    await verifyAsyncDatabase("mariadb", mariaDb, mysqlProbe);
    verifySqliteDatabase(sqliteDb);
  } finally {
    await closeAsyncDriver(postgres);
    await closeAsyncDriver(mysqlDb);
    await closeAsyncDriver(mariaDb);
    try {
      sqliteDb?.$client?.close?.();
    } catch {
      // A failed local file close must not prevent Docker cleanup.
    }
    await Promise.all([removeContainer(postgresql), removeContainer(mysql), removeContainer(mariadb)]);
    await rm(directory, { recursive: true, force: true });
  }
});
