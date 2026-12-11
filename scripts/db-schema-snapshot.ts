// Writes a deterministic snapshot of a database's Wallie schema, grants,
// policies, triggers, publication members and reference data
// (`pnpm db:snapshot`). Diff two snapshots to prove two databases match, e.g.
// a migration squash against the chain it replaced:
//
//   supabase db reset --no-seed && pnpm db:snapshot --out before.txt
//   (change migrations)
//   supabase db reset --no-seed && pnpm db:snapshot --out after.txt
//   diff before.txt after.txt
//
// The query is scripts/sql/schema-snapshot.sql: one read-only SELECT, so the
// same query can be run against a hosted database to check it for drift.
// --hash prints an md5 per object instead of its definition, which keeps a
// remote result small; compare it with a local --hash snapshot.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const fieldSeparator = "\u001f";
const recordSeparator = "\u001e";

export type SnapshotRow = Readonly<{ kind: string; identity: string; definition: string }>;

export const snapshotQueryPath = fileURLToPath(
  new URL("./sql/schema-snapshot.sql", import.meta.url),
);

function localDatabaseUrl() {
  const status = JSON.parse(
    execFileSync("supabase", ["status", "--output", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  ) as { DB_URL?: string };
  if (!status.DB_URL) throw new Error("supabase status did not report a DB_URL.");
  return status.DB_URL;
}

export function parseSnapshot(output: string): SnapshotRow[] {
  return output
    .split(recordSeparator)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record.length > 0)
    .map((record) => {
      const [kind, identity, ...rest] = record.split(fieldSeparator);
      return { kind: kind!, identity: identity!, definition: rest.join(fieldSeparator) };
    });
}

export function formatSnapshot(rows: readonly SnapshotRow[], hash: boolean) {
  if (hash) {
    return rows.map((row) => `${row.kind} ${row.identity} ${md5(row.definition)}\n`).join("");
  }
  return rows.map((row) => `### ${row.kind} ${row.identity}\n${row.definition}\n`).join("");
}

// Same digest as Postgres md5(), so a remote run of the query can wrap each
// definition in md5() and be compared with a local --hash snapshot.
function md5(text: string) {
  return createHash("md5").update(text, "utf8").digest("hex");
}

export function snapshotDatabase(databaseUrl: string) {
  const output = execFileSync(
    "psql",
    [
      "--no-psqlrc",
      "--quiet",
      "--tuples-only",
      "--no-align",
      "--set=ON_ERROR_STOP=1",
      `--field-separator=${fieldSeparator}`,
      `--record-separator=${recordSeparator}`,
      "--file",
      snapshotQueryPath,
      databaseUrl,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, PGOPTIONS: "-c default_transaction_read_only=on" },
      maxBuffer: 512 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return parseSnapshot(output);
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      "db-url": { type: "string" },
      hash: { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const rows = snapshotDatabase(values["db-url"] ?? localDatabaseUrl());
  const text = formatSnapshot(rows, values.hash ?? false);
  if (values.out) {
    writeFileSync(values.out, text);
    console.log(`Wrote ${rows.length} objects to ${values.out}.`);
  } else {
    process.stdout.write(text);
  }
}
