import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

type Command = { exit: number; seconds: number; stubborn: boolean };
type Attempt = { elapsed: number; endedAt: number; exit: number; limit: number };
type Workflow = {
  jobs: Record<string, { steps: { run?: string }[]; "timeout-minutes": number }>;
};

const root = resolve(import.meta.dirname, "../../..");
const provisioningStep =
  /\bapt-get\b|\bplaywright(?:-core)? install\b|bounded-retry|install-browser-runtime/;
const killAfter = 15;

// A network command takes the next queued duration. `timeout` may cut it short,
// but only when it runs with at least the command's privileges, as in Linux.
const network = `#!/usr/bin/bash
[[ -n \${NEEDS_ROOT-} ]] && export VT_AS_ROOT=1
read -r seconds code stubborn < <(head -n 1 "$VT_DIR/queue")
sed -i 1d "$VT_DIR/queue"
if [[ -n \${VT_LIMIT-} && ( \${VT_AS_ROOT:-0} == 0 || \${VT_TIMEOUT_ROOT:-0} == 1 ) ]] && ((seconds > VT_LIMIT)); then
  if [[ $stubborn == 1 ]]; then seconds=$((VT_LIMIT + VT_KILL_AFTER)) code=137; else seconds=$VT_LIMIT code=124; fi
fi
now=$(($(<"$VT_DIR/clock") + seconds))
echo "$now" >"$VT_DIR/clock"
echo "$seconds $code $now \${VT_STEP_LIMIT:-0}" >>"$VT_DIR/log"
exit "$code"
`;
const tools: Record<string, string> = {
  // A download leaves its package in apt's archive folder. Like the real one, it
  // rejects --no-download for package files given by path.
  "apt-get": network.replace(
    "\n",
    `\n[[ $* == *--no-download*/*.deb* ]] && exit 100\n[[ $* == *--download-only* && -n \${APT_ARCHIVES-} ]] && echo downloaded >"$APT_ARCHIVES/fonts.deb"\n`,
  ),
  date: `#!/usr/bin/bash\n[[ $1 == +%s ]] && cat "$VT_DIR/clock"\n`,
  ffmpeg: "#!/usr/bin/bash\n",
  ffprobe: "#!/usr/bin/bash\n",
  "network-command": network,
  // `--with-deps` runs apt through sudo inside Playwright itself.
  pnpm: `#!/usr/bin/bash
case "$*" in
  *install-deps*--dry-run*) echo "All system dependencies are installed" ;;
  *install*--with-deps*) NEEDS_ROOT=1 exec network-command ;;
  *install*) exec network-command ;;
esac
`,
  sleep: `#!/usr/bin/bash\necho $(($(<"$VT_DIR/clock") + $1)) >"$VT_DIR/clock"\n`,
  sudo: `#!/usr/bin/bash\nexport VT_AS_ROOT=1\nexec "$@"\n`,
  timeout: `#!/usr/bin/bash
export VT_KILL_AFTER=\${1#--kill-after=} VT_LIMIT=$2 VT_TIMEOUT_ROOT=\${VT_AS_ROOT:-0}
shift 2
exec "$@"
`,
};

let bin: string;
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "wallie-ci-provisioning-"));
  for (const [name, source] of Object.entries(tools)) {
    writeFileSync(join(bin, name), source);
    chmodSync(join(bin, name), 0o755);
  }
});
afterAll(() => rmSync(bin, { force: true, recursive: true }));

/** Runs the steps of one job against a virtual clock, stopping at the first failure. */
function runJob(steps: string[], queue: Command[], env: Record<string, string> = {}) {
  const directory = mkdtempSync(join(bin, "job-"));
  writeFileSync(join(directory, "clock"), "0\n");
  writeFileSync(join(directory, "log"), "");
  writeFileSync(
    join(directory, "queue"),
    queue.map((item) => `${item.seconds} ${item.exit} ${item.stubborn ? 1 : 0}\n`).join(""),
  );
  let status = 0;
  let stderr = "";
  for (const step of steps) {
    const result = spawnSync("bash", ["-e", "-c", step], {
      cwd: root,
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: `${bin}:/usr/bin:/bin`,
        RUNNER_TEMP: directory,
        VT_DIR: directory,
        ...env,
      },
    });
    status = result.status ?? -1;
    stderr = result.stderr;
    if (status !== 0) break;
  }
  const attempts: Attempt[] = readFileSync(join(directory, "log"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [elapsed, exit, endedAt, limit] = line.split(" ").map(Number);
      return { elapsed, endedAt, exit, limit };
    });
  return {
    attempts,
    elapsed: Number(readFileSync(join(directory, "clock"), "utf8")),
    status,
    stderr,
  };
}

const command = fc.record({
  exit: fc.constantFrom(0, 0, 1, 100),
  seconds: fc.oneof(
    { arbitrary: fc.integer({ max: 60, min: 0 }), weight: 2 },
    { arbitrary: fc.integer({ max: 700, min: 61 }), weight: 1 },
    { arbitrary: fc.integer({ max: 9000, min: 1000 }), weight: 3 },
  ),
  stubborn: fc.boolean(),
});

describe("CI provisioning time limits", () => {
  // Fix: e598b96d (#1015)
  it("bounded-retry.sh stops every attempt at its limit and inside the shared deadline, and reports its own error", () => {
    fc.assert(
      fc.property(
        fc.record({
          attempts: fc.integer({ max: 4, min: 1 }),
          budget: fc.integer({ max: 900, min: 20 }),
          limits: fc.array(fc.integer({ max: 300, min: 1 }), { maxLength: 2, minLength: 1 }),
          queue: fc.array(command, { maxLength: 8, minLength: 8 }),
          sudo: fc.boolean(),
        }),
        ({ attempts, budget, limits, queue, sudo }) => {
          const result = runJob(
            limits.map(
              (limit) =>
                `VT_STEP_LIMIT=${limit} bash scripts/ci/bounded-retry.sh ${sudo ? "--sudo " : ""}${limit} network-command`,
            ),
            queue,
            { BOUNDED_RETRY_ATTEMPTS: `${attempts}`, BOUNDED_RETRY_BUDGET: `${budget}` },
          );
          for (const attempt of result.attempts) {
            expect(attempt.elapsed).toBeLessThanOrEqual(attempt.limit + killAfter);
            expect(attempt.endedAt).toBeLessThanOrEqual(budget);
          }
          expect(result.attempts.length).toBeLessThanOrEqual(attempts * limits.length);
          const succeeded = result.attempts.filter((attempt) => attempt.exit === 0).length;
          if (succeeded === limits.length) {
            expect(result.status).toBe(0);
          } else {
            expect(result.status).toBe(1);
            expect(result.stderr.trim().split("\n").at(-1)).toMatch(/^::error::/);
          }
        },
      ),
      {
        examples: [
          [
            {
              attempts: 3,
              budget: 660,
              limits: [120],
              queue: Array.from({ length: 8 }, () => ({ exit: 0, seconds: 5000, stubborn: false })),
              sudo: true,
            },
          ],
        ],
        numRuns: 12,
      },
    );
  }, 20_000);

  // Fix: e598b96d (#1015)
  it.each([
    ["test.yml", "browser-screenshot-runtime"],
    ["e2e.yml", "e2e-fixtures"],
  ])(
    "the browser provisioning steps of %s %s end before the job timeout however slowly a mirror sends",
    (file, job) => {
      const workflow = parse(
        readFileSync(join(root, ".github/workflows", file), "utf8"),
      ) as Workflow;
      const definition = workflow.jobs[job];
      const steps = definition.steps.flatMap(({ run }) =>
        run && provisioningStep.test(run) ? [run] : [],
      );
      expect(steps.length).toBeGreaterThan(0);
      fc.assert(
        fc.property(fc.array(command, { maxLength: 24, minLength: 24 }), (queue) => {
          const result = runJob(steps, queue);
          expect(result.elapsed).toBeLessThan(definition["timeout-minutes"] * 60);
          if (result.status !== 0) expect(result.stderr).toMatch(/^::error::/m);
        }),
        {
          examples: [
            [
              Array.from({ length: 24 }, (_, index) => ({
                exit: 0,
                seconds: index === 0 ? 465 : 1000,
                stubborn: false,
              })),
            ],
            [
              Array.from({ length: 24 }, (_, index) => ({
                exit: 0,
                seconds: index === 0 ? 10 : 9000,
                stubborn: false,
              })),
            ],
          ],
          numRuns: 8,
        },
      );
    },
    20_000,
  );

  const packages = "bash scripts/ci/install-browser-runtime-packages.sh";
  const cacheRun = (cached: string[], queue: Command[]) => {
    const directory = mkdtempSync(join(bin, "cache-"));
    const [cache, archives] = [join(directory, "cache"), join(directory, "archives")];
    mkdirSync(archives);
    writeFileSync(join(archives, "from-the-runner-image.deb"), "unrelated");
    if (cached.length) mkdirSync(cache);
    for (const name of cached) writeFileSync(join(cache, name), "cached");
    const result = runJob([packages], queue, { APT_ARCHIVES: archives, BROWSER_DEB_CACHE: cache });
    return { ...result, stored: readdirSync(cache).sort() };
  };
  const done = { exit: 0, seconds: 1, stubborn: false };

  it("installs cached browser packages without contacting a mirror", () => {
    // One apt-get call: the local install. An index refresh or a download adds more.
    const result = cacheRun(["fonts.deb"], [done, { exit: 1, seconds: 9000, stubborn: true }]);
    expect(result).toMatchObject({ elapsed: 1, status: 0 });
    expect(result.attempts).toHaveLength(1);
  });

  it("downloads the browser packages when the cache is empty or unusable, and fills only an empty one, with only what it downloaded", () => {
    const queue = Array.from({ length: 8 }, () => done);
    const empty = cacheRun([], queue);
    expect(empty).toMatchObject({ status: 0, stored: ["fonts.deb"] });
    const unusable = cacheRun(["old.deb"], [{ ...done, exit: 100 }, ...queue]);
    expect(unusable).toMatchObject({ status: 0, stored: ["old.deb"] });
    expect(unusable.attempts).toHaveLength(empty.attempts.length + 1);
  });
});
