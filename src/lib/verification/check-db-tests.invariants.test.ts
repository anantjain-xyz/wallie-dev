import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

import timings from "../../../scripts/db-test-timings.json";
import { partitionDbTests } from "./db-test-shards";

const { runSuite } = vi.hoisted(() => ({ runSuite: vi.fn() }));
vi.mock("node:child_process", () => ({
  execFile: Object.assign(() => {}, { [promisify.custom]: runSuite }),
  execFileSync: () =>
    JSON.stringify({
      API_URL: "http://127.0.0.1:1",
      DB_URL: "postgresql://127.0.0.1:2/postgres",
      SERVICE_ROLE_KEY: "synthetic",
    }),
}));
vi.mock("../../../scripts/db-test-lanes", () => ({
  MAX_DATABASE_LANES: 8,
  createDatabaseLanes: async (_url: URL, count: number) =>
    Array.from({ length: count }, (_, index) => `postgresql://127.0.0.1:${index + 3}/postgres`),
  databaseLaneLog: async () => "",
  removeDatabaseLanes: async () => {},
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: async () => ({ data: [{ enabled: true, revision: 1 }], error: null }),
  }),
}));

type Suite = { minutes: number; exitCode: number; shard?: string; lanes?: number };
type Job = { strategy: { matrix: { shard: number[] } }; "timeout-minutes": number };
const shardJob = (
  parse(readFileSync(new URL("../../../.github/workflows/test.yml", import.meta.url), "utf8")) as {
    jobs: Record<string, Job>;
  }
).jobs["database-test-shard"]!;
const shardCount = shardJob.strategy.matrix.shard.length;
/** What the job needs before the suite (install, `supabase start`) and after it (diagnostics). */
const REST_OF_SHARD_JOB_MINUTES = 4;
let runs = 0;
let workdir: string;

/** Runs the script on a pgTAP suite that needs `minutes` and would then exit with `exitCode`. */
async function checkDbTests({ minutes, exitCode, shard, lanes }: Suite) {
  const limits: (number | undefined)[] = [];
  runSuite.mockImplementation((_file: string, _args: string[], options: { timeout?: number }) => {
    limits.push(options.timeout);
    // As Node's execFile: a run past `timeout` is killed and has no exit code.
    const killed = Boolean(options.timeout) && minutes * 60_000 > options.timeout!;
    const result =
      killed || exitCode !== 0
        ? Promise.reject(
            Object.assign(new Error("Command failed"), {
              code: killed ? null : exitCode,
              killed,
              signal: killed ? "SIGTERM" : null,
            }),
          )
        : Promise.resolve({ stderr: "", stdout: "" });
    return Object.assign(result, { child: { stderr: null, stdout: null } });
  });
  const errors: string[] = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));

  const original = process.argv;
  const finished = new Promise<unknown>((resolve) => {
    vi.stubGlobal(
      "process",
      Object.create(process, {
        argv: {
          value: [
            ...["node", "check-db-tests", "--workdir", workdir],
            ...(shard ? ["--shard", shard] : []),
            ...(lanes ? ["--lanes", String(lanes)] : []),
          ],
        },
        exitCode: { set: resolve },
      }),
    );
  });
  try {
    runs += 1;
    await import(/* @vite-ignore */ `../../../scripts/check-db-tests.ts?run=${runs}`);
    const status = await finished;
    if (!lanes) expect(limits).toHaveLength(1);
    return { errors, limit: limits[0], status };
  } finally {
    vi.unstubAllGlobals();
    expect(process.argv).toBe(original);
  }
}

describe("pgTAP suite runner", () => {
  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), "wallie-db-tests-"));
    mkdirSync(join(workdir, "supabase/tests"), { recursive: true });
    writeFileSync(
      join(workdir, "supabase/tests/one.sql"),
      "begin;\nselect plan(1);\nselect pass('ok');\nselect * from finish();\nrollback;\n",
    );
  });
  afterAll(() => rmSync(workdir, { force: true, recursive: true }));
  afterEach(() => vi.restoreAllMocks());

  // Fix: ac2dabca (#1020)
  it("fails and says after how many minutes it stopped the suite, for exactly the runs the limit stopped", async () => {
    const suite = fc.record({
      exitCode: fc.constantFrom(0, 0, 1, 2),
      shard: fc.constantFrom(undefined, `1/${shardCount}`),
      minutes: fc.oneof(
        fc.double({ max: 4, min: 0, noNaN: true }),
        fc.double({ max: 120, min: 20, noNaN: true }),
        fc.double({ max: 20, min: 0, noNaN: true }),
      ),
    });
    await fc.assert(
      fc.asyncProperty(suite, async (input) => {
        const { errors, limit, status } = await checkDbTests(input);
        const limitMinutes = limit! / 60_000;
        if (input.minutes > limitMinutes) {
          expect(errors.join("\n")).toMatch(new RegExp(`stopped after ${limitMinutes} minutes\\b`));
          expect(status).toBe(1);
        } else {
          expect({ errors, status }).toEqual({ errors: [], status: input.exitCode });
        }
      }),
      { numRuns: 40 },
    );
  }, 60_000);

  it("runs each file in exactly one lane and fails when any lane fails", async () => {
    const names = Array.from({ length: 6 }, (_, index) => `lane_${index}.sql`);
    const pass = readFileSync(join(workdir, "supabase/tests/one.sql"), "utf8");
    for (const name of names) writeFileSync(join(workdir, "supabase/tests", name), pass);
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 2, max: 8 }),
          fc.option(fc.constantFrom("one.sql", ...names), { nil: undefined }),
          async (lanes, failing) => {
            const ran: string[] = [];
            const urls: string[] = [];
            const suite = checkDbTests({ minutes: 1, exitCode: 0, lanes });
            runSuite.mockImplementation((_file: string, args: string[]) => {
              const files = readdirSync(args.at(-1)!);
              ran.push(...files);
              urls.push(args[args.indexOf("--db-url") + 1]!);
              const result = files.includes(failing ?? "")
                ? Promise.reject(Object.assign(new Error("Command failed"), { code: 1 }))
                : Promise.resolve({ stderr: "", stdout: "" });
              return Object.assign(result, { child: { stderr: null, stdout: null } });
            });
            const { status } = await suite;
            expect(ran.sort()).toEqual([...names, "one.sql"].sort());
            expect(new Set(urls).size).toBe(urls.length);
            expect(status).toBe(failing ? 1 : 0);
          },
        ),
        { examples: [[4, "one.sql"]], numRuns: 20 },
      );
    } finally {
      for (const name of names) rmSync(join(workdir, "supabase/tests", name));
    }
  }, 60_000);

  it("stops a hung CI shard while its job still has time to print the diagnostics", async () => {
    const shard = `1/${shardCount}`;
    const { errors, limit, status } = await checkDbTests({ exitCode: 0, minutes: 600, shard });
    expect(status).toBe(1);
    expect(errors.join("\n")).toContain("without finishing");
    expect(limit! / 60_000).toBeLessThanOrEqual(
      shardJob["timeout-minutes"] - REST_OF_SHARD_JOB_MINUTES,
    );
  });

  // Fix: ac2dabca (#1020)
  it("lets a passing suite finish when it takes up to half again as long as the recorded timings", async () => {
    const recordedMinutes = (files: string[]) =>
      files.reduce((sum, file) => sum + (timings as Record<string, number>)[file]!, 0) / 60;
    const slowestShard = Math.max(
      ...partitionDbTests(Object.keys(timings), timings, shardCount).map(recordedMinutes),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constant(1.5), fc.double({ max: 1.5, min: 0.5, noNaN: true })),
        async (slowdown) => {
          for (const suite of [
            { minutes: recordedMinutes(Object.keys(timings)) },
            { minutes: slowestShard, shard: `1/${shardCount}` },
          ]) {
            const minutes = suite.minutes * slowdown;
            const run = await checkDbTests({ ...suite, exitCode: 0, minutes });
            expect({ errors: run.errors, status: run.status }).toEqual({ errors: [], status: 0 });
          }
        },
      ),
      { examples: [[1.5]], numRuns: 15 },
    );
  }, 60_000);
});
