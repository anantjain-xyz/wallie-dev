import { execFile, execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";

import type { Database } from "../src/lib/supabase/database.types";
import { instrumentPgTapFile } from "../src/lib/verification/invariant-oracle";

const exec = promisify(execFile);

// The whole suite runs in one process. The limit stops a hung run; it leaves
// room for a slow CI runner and still ends inside the CI job's own timeout.
const SUITE_TIMEOUT_MS = 600_000;
// pg_prove runs files with these extensions (`supabase test db` passes
// `--ext .pg --ext .sql`). Anything else under supabase/tests, such as the
// `\ir` fixtures, is copied beside the generated files unchanged.
const TEST_EXTENSIONS = new Set([".pg", ".sql"]);

function listFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .flatMap((entry) => listFiles(join(path, entry.name)))
    .sort();
}

/**
 * Write the oracle copy of every selected test (see
 * src/lib/verification/invariant-oracle.ts) into a fresh git-ignored directory
 * that mirrors supabase/tests, so `\ir fixtures/...` still resolves. Running
 * the directory mounts it whole, whichever Supabase CLI build runs pg_prove.
 */
function writeOracleSuite(workdir: string, selected: readonly string[]): string {
  const testsRoot = join(workdir, "supabase", "tests");
  const oracleRoot = join(workdir, ".wallie", "db-test-oracle");
  rmSync(oracleRoot, { recursive: true, force: true });
  mkdirSync(oracleRoot, { recursive: true });
  for (const file of listFiles(testsRoot)) {
    if (TEST_EXTENSIONS.has(extname(file))) continue;
    const target = join(oracleRoot, relative(testsRoot, file));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(file, target);
  }
  const tests = new Set(
    (selected.length ? selected.map((path) => resolve(path)) : [testsRoot])
      .flatMap(listFiles)
      .filter((file) => TEST_EXTENSIONS.has(extname(file))),
  );
  if (!tests.size) throw new Error("No pgTAP files were selected.");
  for (const file of tests) {
    const inside = relative(testsRoot, file);
    const target = join(oracleRoot, inside.startsWith("..") ? basename(file) : inside);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      instrumentPgTapFile(readFileSync(file, "utf8"), relative(workdir, file)),
      {
        flag: "wx",
      },
    );
  }
  return oracleRoot;
}

/** Test-only admission: never enable a remote or production database. */
async function main() {
  const args = process.argv.slice(2);
  const workdirIndex = args.indexOf("--workdir");
  const workdir = workdirIndex < 0 ? process.cwd() : resolve(args[workdirIndex + 1] ?? "");
  if (workdirIndex >= 0 && !args[workdirIndex + 1]) throw new Error("Missing local workdir.");
  const files =
    workdirIndex < 0 ? args : args.filter((_, i) => i !== workdirIndex && i !== workdirIndex + 1);
  const status = JSON.parse(
    execFileSync("supabase", ["status", "--output", "json", "--workdir", workdir], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: "1" },
      timeout: 30_000,
    }),
  ) as Record<string, string>;
  const api = new URL(status.API_URL);
  const db = new URL(status.DB_URL);
  for (const url of [api, db]) {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      throw new Error("Database tests require an isolated loopback Supabase project.");
  }
  const key = status.SERVICE_ROLE_KEY || status.SECRET_KEY;
  if (!key) throw new Error("The isolated project's service key is unavailable.");
  const admin = createClient<Database>(api.toString(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: states, error } = await admin.rpc("get_git_continuity_release_state");
  if (error || !states?.[0]) throw new Error("Continuity release state is unavailable.");
  const initial = states[0];
  if (!initial.enabled) {
    const { data, error: enableError } = await admin.rpc("set_git_continuity_release", {
      p_enabled: true,
      p_expected_revision: initial.revision,
      p_reason: "Isolated loopback database regression suite",
    });
    if (enableError || !data?.[0]) throw new Error("Local test admission could not be enabled.");
  }
  let exitCode = 0;
  let oracleRoot: string | undefined;
  try {
    oracleRoot = writeOracleSuite(workdir, files);
    console.log(`Running pgTAP files with the runtime invariant oracle from ${oracleRoot}`);
    const child = exec("supabase", ["test", "db", "--local", "--workdir", workdir, oracleRoot], {
      env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: "1" },
      maxBuffer: 32 * 1024 * 1024,
      timeout: SUITE_TIMEOUT_MS,
    });
    child.child.stdout?.pipe(process.stdout);
    child.child.stderr?.pipe(process.stderr);
    await child;
  } catch (error) {
    // Generation errors name the pgTAP file and the oracle rule it breaks.
    if (!oracleRoot) console.error(error instanceof Error ? error.message : String(error));
    const failure = error as { code?: unknown; killed?: boolean };
    if (failure.killed) {
      console.error(
        `Database tests were stopped after ${SUITE_TIMEOUT_MS / 60_000} minutes without finishing.`,
      );
    }
    exitCode = typeof failure.code === "number" ? failure.code : 1;
  } finally {
    if (oracleRoot) rmSync(oracleRoot, { recursive: true, force: true });
    if (!initial.enabled) {
      // Gate regression tests deliberately advance the revision. This isolated
      // project requires exclusive test use; still CAS the final restoration.
      const { data: current } = await admin.rpc("get_git_continuity_release_state");
      const { data: restored, error: restoreError } = await admin.rpc(
        "set_git_continuity_release",
        {
          p_enabled: false,
          p_expected_revision: current?.[0]?.revision ?? -1,
          p_reason: "Restore paused state after isolated database regression suite",
        },
      );
      if (restoreError || !restored?.[0]) {
        console.error(
          "Local release control changed during tests; inspect it before further work.",
        );
        exitCode = 1;
      }
    }
  }
  process.exitCode = exitCode;
}

void main().catch(() => {
  console.error(
    "Could not run isolated database tests. Start local Supabase with current migrations.",
  );
  process.exitCode = 1;
});
