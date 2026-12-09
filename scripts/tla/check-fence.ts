// TLA+ drift fence (`pnpm check:tla-fence`): hash the SQL functions listed in
// docs/architecture/tla/functions.txt in a migrated database and compare the
// hashes with docs/architecture/tla/functions.sha256. Rules live in
// src/lib/verification/tla-function-fence.ts.
//
// Usage:
//   pnpm check:tla-fence [--db-url <postgres url>]          # check
//   pnpm check:tla-fence --write [--db-url <postgres url>]  # regenerate
//
// The default URL is the local Supabase database (supabase start). The script
// only reads the catalog, through psql.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  compareFence,
  describeFenceFailure,
  type FunctionDefinition,
  formatManifest,
  functionListPath,
  hashFunctionDefinition,
  manifestPath,
  parseFunctionList,
  parseManifest,
} from "../../src/lib/verification/tla-function-fence";

const defaultDatabaseUrl = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

// search_path = pg_catalog makes regprocedure and type names schema-qualified,
// so signatures do not depend on the connection's search_path.
const catalogQuery = String.raw`
set search_path = pg_catalog;
select coalesce(json_agg(json_build_object(
    'listed', listed.signature,
    'signature', procedure.oid::regprocedure::text,
    'identityArguments', pg_get_function_identity_arguments(procedure.oid),
    'result', pg_get_function_result(procedure.oid),
    'language', language.lanname,
    'securityDefiner', procedure.prosecdef,
    'config', procedure.proconfig,
    'volatility', procedure.provolatile,
    'source', procedure.prosrc,
    'sqlBody', case when procedure.prosqlbody is not null then pg_get_function_sqlbody(procedure.oid) end
  ) order by listed.position), '[]'::json)
from json_array_elements_text(:'signatures'::json) with ordinality listed(signature, position)
left join pg_proc procedure on procedure.oid = to_regprocedure(listed.signature)
left join pg_language language on language.oid = procedure.prolang;
`;

type CatalogRow = Omit<FunctionDefinition, "signature"> & {
  listed: string;
  signature: string | null;
};

function parseArgs(argv: readonly string[]) {
  let write = false;
  let databaseUrl = defaultDatabaseUrl;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write") write = true;
    else if (arg === "--db-url" && argv[index + 1]) databaseUrl = argv[++index] ?? databaseUrl;
    else
      throw new Error(`Unknown argument ${arg}. Usage: check-fence.ts [--write] [--db-url <url>]`);
  }
  return { write, databaseUrl };
}

function readCatalog(databaseUrl: string, signatures: readonly string[]): CatalogRow[] {
  const output = execFileSync(
    "psql",
    [
      databaseUrl,
      "-X",
      "-qAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `signatures=${JSON.stringify(signatures)}`,
    ],
    { encoding: "utf8", input: catalogQuery, maxBuffer: 64 * 1024 * 1024, stdio: "pipe" },
  );
  return JSON.parse(output.trim()) as CatalogRow[];
}

function main() {
  const { write, databaseUrl } = parseArgs(process.argv.slice(2));
  const root = process.cwd();
  const listed = parseFunctionList(readFileSync(resolve(root, functionListPath), "utf8"));

  const actual = new Map<string, string>();
  const unresolved: string[] = [];
  for (const row of readCatalog(databaseUrl, listed)) {
    if (row.signature === null) continue;
    if (row.signature !== row.listed) {
      unresolved.push(`${row.listed} resolves to ${row.signature}; list the canonical form.`);
      continue;
    }
    actual.set(row.listed, hashFunctionDefinition({ ...row, signature: row.signature }));
  }
  if (unresolved.length) {
    throw new Error(`${functionListPath} is not canonical:\n${unresolved.join("\n")}`);
  }

  const regenerated = formatManifest(
    listed.flatMap((signature) => {
      const hash = actual.get(signature);
      return hash === undefined ? [] : [{ signature, hash }];
    }),
  );

  if (write) {
    const missing = listed.filter((signature) => !actual.has(signature));
    if (missing.length) {
      console.error(
        `Cannot write ${manifestPath}: these listed functions are not in the database:\n${missing
          .map((signature) => `  - ${signature}`)
          .join("\n")}\nUpdate ${functionListPath} first.`,
      );
      process.exitCode = 1;
      return;
    }
    writeFileSync(resolve(root, manifestPath), regenerated);
    console.log(`Wrote ${manifestPath} (${listed.length} functions).`);
    return;
  }

  const problems = compareFence({
    listed,
    actual,
    manifest: parseManifest(readFileSync(resolve(root, manifestPath), "utf8")),
  });
  if (!problems.length) {
    console.log(`TLA+ drift fence holds: ${listed.length} functions match ${manifestPath}.`);
    return;
  }
  console.error(describeFenceFailure(problems));
  console.log(`----- regenerated ${manifestPath} -----`);
  process.stdout.write(regenerated);
  console.log(`----- end of ${manifestPath} -----`);
  process.exitCode = 1;
}

main();
