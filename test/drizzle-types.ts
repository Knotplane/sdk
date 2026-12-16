import { createMySqlDrizzle } from "@knotplane/drizzle/mysql";
import { createSqliteDrizzle } from "@knotplane/drizzle/sqlite";
import { int, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

const mysqlUsers = mysqlTable("users", {
  id: int("id").primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
});
const sqliteNotes = sqliteTable("notes", {
  id: integer("id").primaryKey(),
  body: text("body").notNull(),
});

async function typedConsumers(): Promise<void> {
  const mysql = await createMySqlDrizzle("mysql://user:password@127.0.0.1:3306/app", {
    schema: { users: mysqlUsers },
    mode: "default",
  });
  const mysqlRows = await mysql.select().from(mysqlUsers);
  const mysqlName: string | undefined = mysqlRows[0]?.name;
  void mysqlName;
  await mysql.query.users.findMany();
  // @ts-expect-error Schema keys remain exact after the dynamic driver boundary.
  await mysql.query.missing.findMany();

  const sqlite = await createSqliteDrizzle("./local.sqlite", { schema: { notes: sqliteNotes } });
  const sqliteRows = await sqlite.select().from(sqliteNotes);
  const sqliteBody: string | undefined = sqliteRows[0]?.body;
  void sqliteBody;
  await sqlite.query.notes.findMany();
  // @ts-expect-error Schema keys remain exact after the dynamic driver boundary.
  await sqlite.query.missing.findMany();
}

void typedConsumers;
