import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { selectDbTestShard } from "./db-test-shards";
import { withoutRepositoryGitEnv } from "./git-environment";

type Step = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: boolean;
};
type Job = {
  needs?: string | string[];
  if?: string;
  env?: Record<string, string>;
  "timeout-minutes"?: number;
  strategy?: { matrix?: { shard?: number[] } };
  steps: Step[];
};
type Workflow = {
  on: Record<string, Record<string, string[]> | null>;
  jobs: Record<string, Job>;
};

const root = fileURLToPath(new URL("../../../", import.meta.url));
const trackedFiles = (...patterns: string[]) =>
  execFileSync("git", ["ls-files", ...patterns], {
    cwd: root,
    encoding: "utf8",
    env: withoutRepositoryGitEnv(process.env),
  })
    .split("\n")
    .filter(Boolean);
const packageScripts = (
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  }
).scripts;

const workflows = new Map(
  trackedFiles(".github/workflows/*.yml", ".github/workflows/*.yaml").map((path) => [
    path.slice(".github/workflows/".length),
    parse(readFileSync(join(root, path), "utf8")) as Workflow,
  ]),
);
const jobs = [...workflows].flatMap(([file, workflow]) =>
  Object.entries(workflow.jobs).map(([name, job]) => ({ file, name, job, workflow })),
);
const label = (step: Step) => step.name ?? step.uses ?? step.run ?? "";
const jobNamed = (file: string, name: string) => {
  const job = workflows.get(file)?.jobs[name];
  if (!job) throw new Error(`${file} has no job ${name}`);
  return job;
};

/** Runs a step's script as the runner does, with `stubs` ahead of the real commands. */
function runStep(
  step: Step,
  options: { directory: string; stubs: Record<string, string>; env?: Record<string, string> },
) {
  const bin = join(options.directory, "bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(options.stubs)) {
    // An earlier step of the job may still run this stub in the background.
    if (existsSync(join(bin, name))) continue;
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  // GitHub runs `bash -e` by default and adds pipefail for `shell: bash`.
  const flags = step.shell === "bash" ? ["-eo", "pipefail"] : ["-e"];
  const run = spawnSync("bash", ["--noprofile", "--norc", ...flags, "-c", step.run ?? ""], {
    cwd: root,
    encoding: "utf8",
    env: {
      GITHUB_OUTPUT: join(options.directory, "output"),
      HOME: options.directory,
      PATH: `${bin}:/usr/bin:/bin`,
      RUNNER_TEMP: options.directory,
      SANDBOX: options.directory,
      ...options.env,
    } as unknown as NodeJS.ProcessEnv,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function inDirectory<T>(run: (directory: string) => T): T {
  const directory = mkdtempSync(join(tmpdir(), "wallie-ci-step-"));
  try {
    return run(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

type Outcome = "success" | "failure" | "skipped";

/** A step condition as GitHub evaluates it; throws on syntax it does not know. */
function stepRuns(step: Step, outcomes: ReadonlyMap<string, Outcome>, jobFailed: boolean) {
  const condition = String(step.if ?? "success()")
    .replace(/^\$\{\{(.*)\}\}$/, "$1")
    .trim();
  const status: Record<string, boolean> = {
    "always()": true,
    "!cancelled()": true,
    "success()": !jobFailed,
    "failure()": jobFailed,
  };
  const terms = condition.split("&&").map((term) => term.trim());
  const values = terms.map((term) => {
    if (term in status) return status[term]!;
    const match = /^steps\.([\w-]+)\.outcome == '(\w+)'$/.exec(term);
    if (!match) throw new Error(`Cannot evaluate step condition "${condition}"`);
    return outcomes.get(match[1]!) === match[2];
  });
  const hasStatusCheck = terms.some((term) => term in status);
  return values.every(Boolean) && (hasStatusCheck || !jobFailed);
}

/** Plays a job in which every step in `failing` fails when it runs. */
function playJob(job: Job, failing: ReadonlySet<Step>) {
  const outcomes = new Map<string, Outcome>();
  const ran: Step[] = [];
  const failed: Step[] = [];
  let jobFailed = false;
  for (const step of job.steps) {
    let outcome: Outcome = "skipped";
    if (stepRuns(step, outcomes, jobFailed)) {
      ran.push(step);
      // A script whose last line is `exit 1` always fails.
      const fails = failing.has(step) || /(?:^|\n)\s*exit [1-9]\d*\s*$/.test(step.run ?? "");
      outcome = fails ? "failure" : "success";
      if (fails) failed.push(step);
      if (fails && !step["continue-on-error"]) jobFailed = true;
    }
    if (step.id) outcomes.set(step.id, outcome);
  }
  return { ran, failed, jobFailed };
}

describe("root commands in CI steps", () => {
  // Steps that can install system packages.
  const provisioning = jobs.flatMap(({ file, name, job }) =>
    job.steps.some((step) => /\bapt\b|apt-get|playwright|scripts\/ci\//.test(step.run ?? ""))
      ? [{ file, name, job }]
      : [],
  );

  // `timeout` marks its children; `sudo` clears the mark but remembers that an
  // unprivileged timeout sits above it; `apt-get` reports both.
  const stubs = {
    timeout: 'shift 2\nUNDER_TIMEOUT=1 exec "$@"',
    sudo: `[ "$1" = -- ] && shift
if [ "$1" = tee ]; then mkdir -p "$SANDBOX$(dirname "$2")"; exec tee "$SANDBOX$2"; fi
if [ -n "$UNDER_TIMEOUT" ]; then export ROOT_UNDER_USER_TIMEOUT=1; fi
unset UNDER_TIMEOUT
exec "$@"`,
    "apt-get": `echo "\${ROOT_UNDER_USER_TIMEOUT:-0} $(cat "$SANDBOX"/etc/apt/apt.conf.d/* 2>/dev/null | tr '\\n' ' ')| $*" >> "$SANDBOX/apt-calls"
case "$*" in *--download-only*|*update*)
  count=$(cat "$SANDBOX/failures" 2>/dev/null || echo 0)
  if [ "$count" -gt 0 ]; then echo $((count - 1)) > "$SANDBOX/failures"; exit 124; fi ;;
esac
case "$*" in *--no-download*|"install -y"*) : > "$SANDBOX/missing" ;; esac`,
    // Like Playwright: a dry run lists what is missing, a real run becomes root by itself.
    pnpm: `case "$*" in
*install-deps*--dry-run*)
  if [ -s "$SANDBOX/missing" ]; then echo "Missing system dependencies"; sed 's/^/  /' "$SANDBOX/missing"; exit 1; fi ;;
*install-deps*|*--with-deps*)
  sudo -- sh -c "apt-get update && apt-get install -y $(tr '\\n' ' ' < "$SANDBOX/missing")" ;;
esac`,
    sleep: "exit 0",
    ffmpeg: "exit 0",
    ffprobe: "exit 0",
    // The runner images already have a Postgres client.
    psql: "exit 0",
    supabase: "exit 0",
    docker: "exit 0",
  };

  /** Every apt-get call a job makes, with where its timeout sits and apt's configuration. */
  function aptCalls(job: Job, missing: string[], failures: number) {
    return inDirectory((directory) => {
      writeFileSync(join(directory, "missing"), missing.map((name) => `${name}\n`).join(""));
      writeFileSync(join(directory, "failures"), String(failures));
      for (const step of job.steps) {
        if (!/\bapt\b|apt-get|playwright|scripts\/ci\//.test(step.run ?? "")) continue;
        const { status, output } = runStep(step, { directory, stubs, env: job.env });
        expect(`${label(step)}: ${status} ${status === 0 ? "" : output}`.trim()).toBe(
          `${label(step)}: 0`,
        );
      }
      const calls = join(directory, "apt-calls");
      if (!existsSync(calls)) return [];
      return readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => {
          const [, underUserTimeout, configuration, command] = /^(\d) (.*?)\| (.*)$/.exec(line)!;
          return { command, configuration, underUserTimeout: underUserTimeout === "1" };
        });
    });
  }

  const packages = fc.uniqueArray(fc.constantFrom("libnss3", "libgbm1", "libasound2t64"), {
    maxLength: 3,
  });

  // Fix: 81fdc07f (#1326)
  it("no job that provisions packages puts a root apt-get under an unprivileged timeout, whatever is missing and however often apt stalls", () => {
    expect(provisioning.length).toBeGreaterThanOrEqual(3);
    for (const { file, name, job } of provisioning) {
      fc.assert(
        fc.property(packages, fc.integer({ min: 0, max: 2 }), (missing, failures) => {
          const unkillable = aptCalls(job, missing, failures).filter(
            (call) => call.underUserTimeout,
          );
          expect({ file, name, unkillable }).toEqual({ file, name, unkillable: [] });
        }),
        { numRuns: 4, examples: [[["libnss3"], 1]] },
      );
    }
  }, 30_000);

  // Fix: 99886f1a (#1013)
  it("every apt-get a provisioning job runs finds at most 3 tries and 15-second mirror timeouts already configured", () => {
    let seen = 0;
    for (const { file, name, job } of provisioning) {
      fc.assert(
        fc.property(packages, (missing) => {
          for (const { command, configuration } of aptCalls(job, missing, 0)) {
            seen += 1;
            const setting = (key: string) =>
              Number(new RegExp(`(?:^| )${key} "(\\d+)";`).exec(configuration!)?.[1] ?? Infinity);
            const limits = {
              retries: setting("Acquire::Retries"),
              http: setting("Acquire::http::Timeout"),
              https: setting("Acquire::https::Timeout"),
            };
            const bounded = limits.retries <= 2 && limits.http <= 15 && limits.https <= 15;
            expect({ file, name, command, limits, bounded }).toMatchObject({ bounded: true });
          }
        }),
        { numRuns: 3, examples: [[["libnss3"]]] },
      );
    }
    expect(seen).toBeGreaterThan(0);
  }, 30_000);
});

describe("secrets in CI workflows", () => {
  // Fix: 8ee6b1ad (#1342)
  it("every secret reaches only the env of a step that names it, never a workflow, a job or a step that runs third-party setup", () => {
    const misplaced: string[] = [];
    let found = 0;
    const visit = (value: unknown, path: (string | number)[], file: string) => {
      if (typeof value === "object" && value !== null) {
        for (const [key, child] of Object.entries(value)) visit(child, [...path, key], file);
        return;
      }
      if (typeof value !== "string" || !/\$\{\{[^}]*\bsecrets\b|^inherit$/.test(value)) return;
      found += 1;
      const [top, job, steps, index, field, variable, ...rest] = path;
      const where = `${file}: ${path.join(".")}`;
      const inStepEnv =
        top === "jobs" && steps === "steps" && field === "env" && variable && rest.length === 0;
      if (!inStepEnv) {
        misplaced.push(where);
        return;
      }
      const step = workflows.get(file)!.jobs[String(job)]!.steps[Number(index)]!;
      // `node <file>` reads the variable in that file, relative to mobile/.
      const script = /^node ([\w./-]+)$/.exec(step.run?.trim() ?? "")?.[1];
      const source = script ? readFileSync(join(root, "mobile", script), "utf8") : step.run;
      const installs = /\b(?:pnpm|npm|npx|yarn)\b/.test(step.run ?? "");
      if (step.uses || installs || !source?.includes(String(variable))) misplaced.push(where);
    };
    for (const [file, workflow] of workflows) visit(workflow, [], file);
    expect(found).toBeGreaterThan(0);
    expect(misplaced).toEqual([]);
  });
});

describe("required CI gates", () => {
  // Any filter other than the branch list (paths, types) could skip a pull request.
  const runsOnEveryPullRequestIntoMain = (file: string) => {
    const trigger = workflows.get(file)!.on.pull_request;
    if (trigger === undefined) return false;
    const settings: Record<string, string[]> = trigger ?? {};
    const { branches = ["main"], ...filters } = settings;
    return branches.includes("main") && Object.keys(filters).length === 0;
  };

  // Fix: 3c191cc0 (#314)
  it("every command of check:fast runs in a job that lint-and-format waits for on every pull request into main, whichever other commands fail", () => {
    const commands = packageScripts["check:fast"]!.split(" && ");
    const gate = jobNamed("lint-and-format.yml", "lint-and-format");
    expect(runsOnEveryPullRequestIntoMain("lint-and-format.yml") && gate.if === "always()").toBe(
      true,
    );
    const needed = [gate.needs ?? []].flat().map((name) => jobNamed("lint-and-format.yml", name));
    expect(needed.map((job) => job.if)).toEqual(needed.map(() => undefined));
    const checks = needed.flatMap((job) =>
      job.steps.filter((step) => commands.includes(step.run?.trim() ?? "")),
    );
    fc.assert(
      fc.property(fc.subarray(checks), (failing) => {
        const plays = needed.map((job) => playJob(job, new Set(failing)));
        const commandsRun = plays.flatMap(({ ran }) => ran.map((step) => step.run?.trim()));
        expect(commands.filter((command) => !commandsRun.includes(command))).toEqual([]);
        expect(plays.map(({ jobFailed }) => jobFailed)).toEqual(
          needed.map((job) => job.steps.some((step) => failing.includes(step))),
        );
      }),
    );
  });

  // Fix: 075d6fdb (#417)
  it("every pgTAP file runs in exactly one shard of a job that database-tests waits for on every pull request into main", () => {
    const weights = JSON.parse(
      readFileSync(join(root, "scripts/db-test-timings.json"), "utf8"),
    ) as Record<string, number>;
    const files = trackedFiles("supabase/tests")
      .filter((path) => /\.(?:sql|pg)$/.test(path))
      .map((path) => path.slice("supabase/tests/".length));
    expect(files.length).toBeGreaterThan(50);
    const gate = jobNamed("test.yml", "database-tests");
    expect(runsOnEveryPullRequestIntoMain("test.yml") && gate.if === "always()").toBe(true);

    const runs = new Map(files.map((file) => [file, 0]));
    for (const need of [gate.needs ?? []].flat()) {
      const job = jobNamed("test.yml", need);
      expect(job.if).toBeUndefined();
      for (const step of playJob(job, new Set()).ran) {
        const count = /^pnpm check:db-tests --shard \$\{\{ matrix\.shard \}\}\/(\d+)$/.exec(
          step.run?.trim() ?? "",
        )?.[1];
        if (count === undefined) continue;
        for (const index of job.strategy?.matrix?.shard ?? []) {
          for (const file of selectDbTestShard(files, weights, { index, count: Number(count) })) {
            runs.set(file, runs.get(file)! + 1);
          }
        }
      }
    }
    expect([...runs].filter(([, count]) => count !== 1)).toEqual([]);
  });

  // Fix: 075d6fdb (#417)
  it.each([
    ["test.yml", "database-tests"],
    ["lint-and-format.yml", "lint-and-format"],
  ])("%s: %s passes only when every job it waits for succeeded", (file, name) => {
    const gate = jobNamed(file, name);
    const needs = [gate.needs ?? []].flat();
    expect(needs).toHaveLength(2);
    const results = ["success", "failure", "cancelled", "skipped"];
    const [step] = gate.steps;
    const variables = Object.entries(step!.env ?? {}).map(([variable, value]) => {
      const need = /^\$\{\{ needs\.([\w-]+)\.result \}\}$/.exec(value)?.[1];
      return { variable, need };
    });
    expect(variables.map(({ need }) => need).sort()).toEqual([...needs].sort());
    inDirectory((directory) => {
      for (const first of results) {
        for (const second of results) {
          const outcome = new Map([
            [needs[0], first],
            [needs[1], second],
          ]);
          const env = Object.fromEntries(
            variables.map(({ variable, need }) => [variable, outcome.get(need ?? "") ?? ""]),
          );
          const passed = runStep(step!, { directory, stubs: {}, env }).status === 0;
          expect({ first, second, passed }).toEqual({
            first,
            second,
            passed: first === "success" && second === "success",
          });
        }
      }
    });
  });
});

/** Matches a direct start and the background start in scripts/ci/start-supabase.sh. */
const startsSupabase = /\bsupabase start\b|\bstart-supabase\.sh begin\b/;

describe("CI jobs that start Supabase", () => {
  it("wait for the background start before the first step that could use the database", () => {
    const background = jobs.filter(({ job }) =>
      job.steps.some((step) => step.run?.includes("start-supabase.sh begin")),
    );
    expect(background.length).toBeGreaterThanOrEqual(3);
    for (const { file, name, job } of background) {
      const runs = job.steps.map((step) => step.run ?? "");
      const begin = runs.indexOf("bash scripts/ci/start-supabase.sh begin");
      const wait = runs.indexOf("bash scripts/ci/start-supabase.sh wait");
      const between = runs.slice(begin + 1, wait).filter(Boolean);
      expect({ file, name, began: begin >= 0, waited: wait > begin }).toEqual({
        file,
        name,
        began: true,
        waited: true,
      });
      expect(between.filter((run) => /\bsupabase\b|db|bench:|check:/.test(run))).toEqual([]);
    }
  });

  it("reserve every host port in supabase/config.toml before any other step", () => {
    const ports = [
      ...readFileSync(join(root, "supabase/config.toml"), "utf8").matchAll(
        /^(?:[a-z0-9]+_)?port = (\d+)$/gm,
      ),
    ]
      .map((match) => Number(match[1]))
      // Linux hands out ports from 32768 up; the edge runtime inspector sits below that.
      .filter((port) => port >= 32768);
    expect(ports.length).toBeGreaterThanOrEqual(3);

    const starting = jobs.filter(({ job }) =>
      job.steps.some((step) => startsSupabase.test(step.run ?? "")),
    );
    expect(starting.length).toBeGreaterThanOrEqual(3);
    for (const { file, name, job } of starting) {
      const reserved = /ip_local_reserved_ports=(\d+)-(\d+)$/.exec(job.steps[0]?.run ?? "");
      const missing = ports.filter(
        (port) => !reserved || port < Number(reserved[1]) || port > Number(reserved[2]),
      );
      expect({ file, name, missing }).toEqual({ file, name, missing: [] });
    }
  });
});

describe("CI steps that explain a failure", () => {
  const logLines = fc.array(
    fc.stringMatching(/^[a-z]{1,8}( [a-z0-9:/.]{1,10}){0,3}$/).map((text) => `log ${text}`),
    { minLength: 1, maxLength: 5 },
  );

  // Fix: aaf96916 (#1138)
  it("every supabase start fails its job exactly when the start fails, and then prints all captured output", () => {
    const starts = jobs.flatMap(({ name, job }) =>
      job.steps
        .filter((step) => startsSupabase.test(step.run ?? ""))
        .map((step) => ({
          name,
          // A background start reports its result in the step that waits for it.
          steps: [step, ...job.steps.filter(({ run }) => run?.includes("start-supabase.sh wait"))],
        })),
    );
    expect(starts.length).toBeGreaterThanOrEqual(3);
    fc.assert(
      fc.property(
        fc.constantFrom(...starts),
        logLines,
        logLines,
        fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 255 })),
        ({ name, steps }, stdout, stderr, status) => {
          const run = inDirectory((directory) => {
            writeFileSync(join(directory, "stdout"), `${stdout.join("\n")}\n`);
            writeFileSync(join(directory, "stderr"), `${stderr.join("\n")}\n`);
            const supabase = `cat "$SANDBOX/stdout"; cat "$SANDBOX/stderr" >&2; exit ${status}`;
            const stubs = { docker: "exit 0", psql: "exit 0", supabase };
            let result = { status: 0 as number | null, output: "" };
            for (const step of steps) {
              result = runStep(step, { directory, stubs });
              if (result.status !== 0) break;
            }
            return result;
          });
          const printed = run.output.split("\n");
          expect({ name, failed: run.status !== 0 }).toEqual({ name, failed: status !== 0 });
          if (status !== 0) {
            expect([...stdout, ...stderr].filter((line) => !printed.includes(line))).toEqual([]);
          }
        },
      ),
      {
        numRuns: 40,
        examples: starts.map((start) => [start, ["log out"], ["log err"], 1]),
      },
    );
  }, 30_000);

  // Fix: aaf96916 (#1138)
  it("every diagnostics script that runs on failure succeeds whichever containers exist, and prints the database container's logs if it exists", () => {
    const diagnostics = jobs.flatMap(({ name, job }) =>
      job.steps
        .filter((step) => step.if?.includes("failure()") && step.run)
        .map((step) => ({ name, step })),
    );
    expect(diagnostics.length).toBeGreaterThanOrEqual(2);
    fc.assert(
      fc.property(
        fc.constantFrom(...diagnostics),
        fc.subarray(["supabase_db_wallie-dev", "supabase_kong_wallie-dev"]),
        logLines,
        ({ name, step }, containers, logs) => {
          const run = inDirectory((directory) => {
            for (const container of containers) {
              writeFileSync(join(directory, `container-${container}`), `${logs.join("\n")}\n`);
            }
            // Like Docker: `ps` always works, a container command needs its container.
            const docker = `[ "$1" = ps ] && exit 0
[ "$1" = container ] && shift
file="$SANDBOX/container-$2"
[ -f "$file" ] || { echo "Error response from daemon: No such container: $2" >&2; exit 1; }
[ "$1" = logs ] && cat "$file"
exit 0`;
            return runStep(step, { directory, stubs: { docker } });
          });
          expect({ name, status: run.status }).toEqual({ name, status: 0 });
          if (containers.includes("supabase_db_wallie-dev")) {
            expect(logs.filter((line) => !run.output.split("\n").includes(line))).toEqual([]);
          }
        },
      ),
      { numRuns: 40, examples: [[diagnostics[0]!, [], ["log"]]] },
    );
  }, 30_000);
});

describe("CI step failures", () => {
  // Fix: 9d7ec3b6 (#1164)
  it("a stale database type file never stops a step that would otherwise run, and always uploads the regenerated file", () => {
    const job = jobNamed("test.yml", "database-checks");
    const drift = job.steps.find((step) => step.run?.trim() === "pnpm db:types:check")!;
    const others = job.steps.filter((step) => step !== drift && step.run);
    fc.assert(
      fc.property(fc.subarray(others), (failing) => {
        const clean = playJob(job, new Set(failing));
        const drifted = playJob(job, new Set([...failing, drift]));
        // A setup failure before the type check skips it in both plays.
        if (!clean.ran.includes(drift)) return;
        expect(clean.ran.filter((step) => !drifted.ran.includes(step)).map(label)).toEqual([]);

        const regenerated = drifted.ran.findIndex((step) => step.run?.trim() === "pnpm db:types");
        const uploaded = drifted.ran.findIndex(
          (step) =>
            step.uses?.startsWith("actions/upload-artifact@") &&
            step.with?.path === "src/lib/supabase/database.types.ts",
        );
        expect({ regenerated: regenerated >= 0, uploaded: uploaded > regenerated }).toEqual({
          regenerated: true,
          uploaded: true,
        });
      }),
      { examples: [[[]]] },
    );
  });

  // Fix: 9d7ec3b6 (#1164)
  it("in every job of every workflow, any set of failing steps fails the job", () => {
    expect(readdirSync(join(root, ".github/workflows")).length).toBe(workflows.size);
    for (const { file, name, job } of jobs) {
      fc.assert(
        fc.property(fc.subarray(job.steps), (failing) => {
          const { failed, jobFailed } = playJob(job, new Set(failing));
          expect({ file, name, failed: failed.map(label), jobFailed }).toMatchObject({
            jobFailed: failed.length > 0,
          });
        }),
      );
    }
  });
});
