/**
 * Test support: SQL routine definitions read from supabase/migrations, in
 * apply order, so a test can check the definition a fresh database ends up
 * with. The baseline (20260422000000_init.sql) is pg_dump output:
 *
 *   CREATE FUNCTION internal.f(p_id uuid) RETURNS text
 *       LANGUAGE sql STABLE
 *       AS $$ ... $$;
 *
 * Later migrations are hand-written (`create or replace function ... as $$`).
 * Both shapes are read; the last definition of a name wins, as it does in the
 * database.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const migrationsDirectory = fileURLToPath(
  new URL("../../supabase/migrations", import.meta.url),
);

export type MigrationSource = Readonly<{ file: string; sql: string }>;

export type RoutineDefinition = Readonly<{
  /** Migration file the definition is in. */
  file: string;
  /** The whole CREATE statement, through its closing dollar quote and semicolon. */
  statement: string;
  /** The routine body between its dollar quotes. */
  body: string;
}>;

/** Every migration, in apply order. */
export function migrationSources(): MigrationSource[] {
  return readdirSync(migrationsDirectory)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(migrationsDirectory, file), "utf8") }));
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every CREATE of the schema-qualified routine `name`, in apply order. */
export function routineDefinitions(name: string): RoutineDefinition[] {
  const header = new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?(?:function|procedure)\\s+${escapeRegExp(name)}\\s*\\(`,
    "gi",
  );
  const definitions: RoutineDefinition[] = [];
  for (const { file, sql } of migrationSources()) {
    for (const match of sql.matchAll(header)) {
      const quote = /\bas\s+(\$[A-Za-z_]*\$)/i.exec(sql.slice(match.index));
      if (!quote) throw new Error(`${file}: ${name} has no dollar-quoted body.`);
      const bodyStart = match.index + quote.index + quote[0].length;
      const bodyEnd = sql.indexOf(quote[1], bodyStart);
      if (bodyEnd < 0) throw new Error(`${file}: ${name} has an unterminated body.`);
      const statementEnd = sql.indexOf(";", bodyEnd + quote[1].length);
      definitions.push({
        file,
        statement: sql.slice(match.index, statementEnd + 1),
        body: sql.slice(bodyStart, bodyEnd),
      });
    }
  }
  return definitions;
}

/** The definition a fresh database ends up with. Throws if there is none. */
export function latestRoutine(name: string): RoutineDefinition {
  const latest = routineDefinitions(name).at(-1);
  if (!latest) throw new Error(`No migration defines ${name}.`);
  return latest;
}
