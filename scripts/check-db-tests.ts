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
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";

import type { Database } from "../src/lib/supabase/database.types";
import {
  type DbTestShard,
  measureDbTestDurations,
  parseDbTestShard,
  partitionDbTests,
  selectDbTestShard,
} from "../src/lib/verification/db-test-shards";
import { instrumentPgTapFile } from "../src/lib/verification/invariant-oracle";
import {
  createDatabaseLanes,
  databaseLaneLog,
  MAX_DATABASE_LANES,
  removeDatabaseLanes,
} from "./db-test-lanes";

const exec = promisify(execFile);

// The selected files run in one process. The limit stops a hung run and leaves
// room for a slow machine. A shard takes about a minute, and its CI job
// (10 minutes, setup included) needs time left to report what hung.
const SUITE_TIMEOUT_MS = 600_000;
const SHARD_TIMEOUT_MS = 300_000;
// pg_prove runs files with these extensions (`supabase test db` passes
// `--ext .pg --ext .sql`). Anything else under supabase/tests, such as the
// `\ir` fixtures, is copied beside the generated files unchanged.
const TEST_EXTENSIONS = new Set([".pg", ".sql"]);
// Recorded seconds per pgTAP file, keyed by path under supabase/tests. Only
// balances `--shard` and `--lanes`; refresh with a full `pnpm check:db-tests --record-timings`.
const TIMINGS_PATH = fileURLToPath(new URL("./db-test-timings.json", import.meta.url));

function listFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .flatMap((entry) => listFiles(join(path, entry.name)))
    .sort();
}

/** A bad command line; reported without the local-stack hint. */
class UsageError extends Error {}

/** Key of a test file in the timings file and the oracle directory. */
function suiteKey(testsRoot: string, file: string): string {
  const inside = relative(testsRoot, file);
  return inside.startsWith("..") ? basename(file) : inside;
}

/** The pgTAP files to run: the given paths (or all of supabase/tests), then one shard. */
function selectTests(
  testsRoot: string,
  selected: readonly string[],
  shard: DbTestShard | undefined,
): string[] {
  const tests = [
    ...new Set(
      (selected.length ? selected.map((path) => resolve(path)) : [testsRoot])
        .flatMap(listFiles)
        .filter((file) => TEST_EXTENSIONS.has(extname(file))),
    ),
  ];
  if (!tests.length) throw new UsageError("No pgTAP files were selected.");
  if (!shard) return tests;
  const byKey = new Map(tests.map((file) => [suiteKey(testsRoot, file), file]));
  const weights = JSON.parse(readFileSync(TIMINGS_PATH, "utf8")) as Record<string, number>;
  return selectDbTestShard([...byKey.keys()], weights, shard).map((key) => byKey.get(key)!);
}

/**
 * Write the oracle copy of every selected test (see
 * src/lib/verification/invariant-oracle.ts) into a fresh git-ignored directory
 * that mirrors supabase/tests, so `\ir fixtures/...` still resolves. Running
 * the directory mounts it whole, whichever Supabase CLI build runs pg_prove.
 */
function writeOracleSuite(workdir: string, oracleRoot: string, tests: readonly string[]) {
  const testsRoot = join(workdir, "supabase", "tests");
  mkdirSync(oracleRoot, { recursive: true });
  for (const file of listFiles(testsRoot)) {
    if (TEST_EXTENSIONS.has(extname(file))) continue;
    const target = join(oracleRoot, relative(testsRoot, file));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(file, target);
  }
  for (const file of tests) {
    const target = join(oracleRoot, suiteKey(testsRoot, file));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      instrumentPgTapFile(readFileSync(file, "utf8"), relative(workdir, file)),
      {
        flag: "wx",
      },
    );
  }
}

/**
 * Merge measured seconds into the timings file. Files no longer under
 * supabase/tests are dropped; files this run did not measure keep their value.
 */
function recordTimings(testsRoot: string, measured: Record<string, number>) {
  const current = JSON.parse(readFileSync(TIMINGS_PATH, "utf8")) as Record<string, number>;
  const present = new Set(
    listFiles(testsRoot)
      .filter((file) => TEST_EXTENSIONS.has(extname(file)))
      .map((file) => suiteKey(testsRoot, file)),
  );
  const merged = Object.fromEntries(
    [...present].sort().flatMap((key) => {
      const value = measured[key] ?? current[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  );
  writeFileSync(TIMINGS_PATH, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(
    `Recorded ${Object.keys(measured).length} pgTAP timings in ${relative(process.cwd(), TIMINGS_PATH)}.`,
  );
}

/** Pulls `--name value` (or a bare `--name` flag) out of the arguments. */
function takeOption(args: string[], name: string, hasValue: boolean): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = hasValue ? args[index + 1] : "";
  if (hasValue && (!value || value.startsWith("--")))
    throw new UsageError(`Missing value for ${name}.`);
  args.splice(index, hasValue ? 2 : 1);
  return value;
}

function parseLanes(value: string | undefined): number {
  if (value === undefined) return 1;
  if (!/^[1-9]$/.test(value) || Number(value) > MAX_DATABASE_LANES)
    throw new UsageError(`Invalid --lanes "${value}". Use 1 to ${MAX_DATABASE_LANES}.`);
  return Number(value);
}

/** Test-only admission: never enable a remote or production database. */
async function main() {
  const files = process.argv.slice(2);
  const workdirOption = takeOption(files, "--workdir", true);
  const shardOption = takeOption(files, "--shard", true);
  const recordTimingsOption = takeOption(files, "--record-timings", false) !== undefined;
  const lanes = parseLanes(takeOption(files, "--lanes", true));
  if (recordTimingsOption && lanes > 1)
    throw new UsageError("Record timings without --lanes: lanes compete for the CPU.");
  const workdir = workdirOption === undefined ? process.cwd() : resolve(workdirOption);
  let shard: DbTestShard | undefined;
  try {
    shard = shardOption === undefined ? undefined : parseDbTestShard(shardOption);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const testsRoot = join(workdir, "supabase", "tests");
  const tests = selectTests(testsRoot, files, shard);
  if (shard) {
    console.log(`Shard ${shard.index}/${shard.count}: ${tests.length} pgTAP files.`);
    if (!tests.length) return;
  }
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
  let written = false;
  const oracleRoot = join(workdir, ".wallie", "db-test-oracle");
  const timeout = shard ? SHARD_TIMEOUT_MS : SUITE_TIMEOUT_MS;

  /** Runs the pgTAP files under `directory`; reports a failure as an exit code. */
  async function runSuite(directory: string, target: readonly string[], stream: boolean) {
    const startedAt = Date.now();
    const lines: { at: number; text: string }[] = [];
    let partial = "";
    let output = "";
    const child = exec("supabase", ["test", "db", ...target, "--workdir", workdir, directory], {
      env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: "1" },
      maxBuffer: 32 * 1024 * 1024,
      timeout,
    });
    child.child.stdout?.on("data", (chunk: Buffer) => {
      if (stream) process.stdout.write(chunk);
      else output += chunk.toString("utf8");
      const pieces = (partial + chunk.toString("utf8")).split("\n");
      partial = pieces.pop() ?? "";
      const at = Date.now();
      for (const text of pieces) lines.push({ at, text });
    });
    if (stream) child.child.stderr?.pipe(process.stderr);
    else child.child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    let code = 0;
    try {
      await child;
    } catch (error) {
      const failure = error as { code?: unknown; killed?: boolean };
      if (failure.killed) {
        console.error(
          `Database tests were stopped after ${timeout / 60_000} minutes without finishing.`,
        );
      }
      code = typeof failure.code === "number" ? failure.code : 1;
    }
    return { code, lines, output, startedAt };
  }

  try {
    rmSync(oracleRoot, { recursive: true, force: true });
    if (lanes === 1) {
      writeOracleSuite(workdir, oracleRoot, tests);
      written = true;
      console.log(`Running pgTAP files with the runtime invariant oracle from ${oracleRoot}`);
      const run = await runSuite(oracleRoot, ["--local"], true);
      exitCode = run.code;
      if (recordTimingsOption && exitCode === 0) {
        recordTimings(testsRoot, measureDbTestDurations(run.lines, run.startedAt, oracleRoot));
      }
    } else {
      const byKey = new Map(tests.map((file) => [suiteKey(testsRoot, file), file]));
      if (byKey.size !== tests.length) throw new Error("Two selected pgTAP files share a name.");
      const weights = JSON.parse(readFileSync(TIMINGS_PATH, "utf8")) as Record<string, number>;
      const groups = partitionDbTests([...byKey.keys()], weights, lanes).filter(
        (group) => group.length > 0,
      );
      const directories = groups.map((group, index) => {
        const directory = join(oracleRoot, `lane-${index + 1}`);
        writeOracleSuite(
          workdir,
          directory,
          group.map((key) => byKey.get(key)!),
        );
        return directory;
      });
      const urls = await createDatabaseLanes(db, groups.length);
      written = true;
      console.log(`Running ${tests.length} pgTAP files in ${groups.length} isolated databases.`);
      const runs = await Promise.all(
        directories.map(async (directory, index) => {
          const run = await runSuite(directory, ["--db-url", urls[index]!], false);
          // Whole lanes, one after the other: interleaved TAP output is unreadable.
          const seconds = Math.round((Date.now() - run.startedAt) / 1000);
          console.log(
            `Lane ${index + 1}/${groups.length} finished in ${seconds}s with exit code ${run.code}.\n${run.output}`,
          );
          if (run.code !== 0) {
            const log = await databaseLaneLog(index).catch(() => "It is unavailable.");
            console.error(`Database log of lane ${index + 1}/${groups.length}:\n${log}`);
          }
          return run;
        }),
      );
      exitCode = runs.find((run) => run.code !== 0)?.code ?? 0;
    }
  } catch (error) {
    // Generation errors name the pgTAP file and the oracle rule it breaks.
    if (!written) console.error(error instanceof Error ? error.message : String(error));
    exitCode = 1;
  } finally {
    rmSync(oracleRoot, { recursive: true, force: true });
    if (lanes > 1) await removeDatabaseLanes();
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

void main().catch((error: unknown) => {
  // Other errors stay generic: `supabase status` output carries service keys.
  console.error(
    error instanceof UsageError
      ? error.message
      : "Could not run isolated database tests. Start local Supabase with current migrations.",
  );
  process.exitCode = 1;
});
