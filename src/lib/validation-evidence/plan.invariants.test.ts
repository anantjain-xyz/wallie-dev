import { posix } from "node:path";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { SandboxHandle } from "@/lib/sandbox/types";

import { validationPlanSchema } from "./contracts";
import { prepareValidationPlan, readValidationPlan, validationPlanInstructions } from "./plan";

/** One file system for every run. Relative paths resolve inside the checkout, as in a sandbox. */
function sandboxAt(repoPath: string) {
  const files = new Map<string, string>();
  const at = (path: string) => posix.resolve(repoPath, path);
  const sandbox: SandboxHandle = {
    exec: async (_, args) => {
      const text = files.get(at(args[2]));
      return {
        exitCode: Promise.resolve(text === undefined ? 1 : 0),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => ({ stderr: "", stdout: text ?? "" }),
      };
    },
    id: "sandbox",
    readFile: async (path) => files.get(at(path)) ?? null,
    repoPath,
    stop: async () => undefined,
    writeFile: async (path, data) => void files.set(at(path), String(data)),
  };
  return { files, sandbox };
}

const planOf = (command: string) => ({
  commands: [{ command, key: "tests", reports: [], timeoutSeconds: 60 }],
  version: 1 as const,
});

describe("the validation plan file", () => {
  // Fix: 3ea0c14b (#627)
  it("belongs to one run and lies outside the checkout, whatever other runs write and in whatever order", async () => {
    const order = fc.uniqueArray(fc.uuid(), { maxLength: 5, minLength: 2 }).chain((runIds) =>
      fc.tuple(
        fc.constant(runIds),
        fc.shuffledSubarray(
          runIds.flatMap((_, run) => [run, run]),
          { minLength: runIds.length * 2 },
        ),
      ),
    );
    await fc.assert(
      fc.asyncProperty(
        order,
        fc.constantFrom("/vercel/sandbox", "/home/user/repo", "/home/daytona/repo", "/tmp/repo"),
        async ([runIds, turns], repoPath) => {
          const { files, sandbox } = sandboxAt(repoPath);
          const prepared = new Set<number>();
          for (const run of turns) {
            const runId = runIds[run];
            if (!prepared.has(run)) {
              prepared.add(run);
              await prepareValidationPlan(sandbox, runId);
              continue;
            }
            // The agent writes where the instructions of its run tell it to.
            const path = /validation commands to `([^`]+)`/.exec(validationPlanInstructions(runId));
            await sandbox.writeFile(path?.[1] ?? "", JSON.stringify(planOf(`check ${run}`)));
          }
          for (const [run, runId] of runIds.entries())
            expect(await readValidationPlan({ runId, sandbox, secrets: [] })).toEqual(
              planOf(`check ${run}`),
            );
          expect([...files.keys()].filter((path) => path.startsWith(`${repoPath}/`))).toEqual([]);
        },
      ),
    );
  });

  // Fix: 3ea0c14b (#627)
  it("is accepted when every credential assignment and Authorization header holds one environment reference, and refused when any holds a literal", async () => {
    const characters = (alphabet: string, minLength: number, maxLength: number) =>
      fc.string({ maxLength, minLength, unit: fc.constantFrom(...alphabet) });
    const credential = fc
      .record({
        braces: fc.boolean(),
        isLiteral: fc.boolean(),
        literal: characters("abcdefghijkmnpqrstuvwxyz23456789", 12, 20),
        name: fc.constantFrom("TOKEN", "NPM_TOKEN", "api_key", "DB_PASSWORD", "CLIENT_SECRET"),
        shape: fc.constantFrom(
          (name: string, value: string) => `${name}=${value} pnpm test`,
          (name: string, value: string) => `${name}="${value}" pnpm test`,
          (_: string, value: string) => `curl -H 'Authorization: Bearer ${value}' localhost`,
        ),
        variable: characters("ABCXYZ_", 1, 8),
      })
      .map(({ braces, isLiteral, literal, name, shape, variable }) => ({
        command: shape(name, isLiteral ? literal : braces ? `\${${variable}}` : `$${variable}`),
        isLiteral,
      }));
    await fc.assert(
      fc.asyncProperty(
        fc.array(credential, { maxLength: 6, minLength: 1 }),
        fc.uuid(),
        async (credentials, runId) => {
          const { sandbox } = sandboxAt("/repo");
          const plan = {
            commands: credentials.map(({ command }, index) => ({
              command,
              key: `check-${index}`,
              reports: [],
              timeoutSeconds: 60,
            })),
            version: 1 as const,
          };
          await prepareValidationPlan(sandbox, runId, plan);
          const read = readValidationPlan({ runId, sandbox, secrets: [] });
          if (credentials.some(({ isLiteral }) => isLiteral))
            await expect(read).rejects.toMatchObject({
              diagnostic: { failure: "sensitive_material" },
            });
          else await expect(read).resolves.toEqual(plan);
        },
      ),
      { numRuns: 200 },
    );
  });

  /** The text Postgres makes of a `jsonb` value, whose bytes `pin_session_validation_plan` limits. */
  const jsonbText = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(jsonbText).join(", ")}]`;
    if (typeof value === "object" && value)
      return `{${Object.entries(value)
        .map(([key, field]) => `${JSON.stringify(key)}: ${jsonbText(field)}`)
        .join(", ")}}`;
    return JSON.stringify(value);
  };

  it("is accepted exactly when the database would store it, however close to the limit it is", async () => {
    const LIMIT = 65_536;
    const reports = fc.nat({ max: 3 }).map((count) =>
      Array.from({ length: count }, (_, index) => ({
        key: `r${index}`,
        kind: "report" as const,
        path: `r${index}.json`,
        required: true,
      })),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(reports, { maxLength: 20, minLength: 18 }),
        // Characters that take one, two or more bytes in the stored text.
        fc.constantFrom("x", "\u00e9", '"', "\t"),
        // From well under the limit to just past it. The unstored spaces are in between.
        fc.integer({ max: 20, min: -1_200 }),
        async (reportLists, character, distance) => {
          const commands = reportLists.map((list, index) => ({
            command: character,
            key: `check-${index}`,
            reports: list,
            timeoutSeconds: 60,
          }));
          const plan = { commands, version: 1 as const };
          let missing = LIMIT + distance - Buffer.byteLength(jsonbText(plan));
          for (const command of commands) {
            const added = Math.min(4_000, Math.max(0, missing));
            const wide = Math.min(50, Math.floor(added / 6));
            const text = character.repeat(wide);
            const wideBytes = Buffer.byteLength(JSON.stringify(text)) - 2;
            command.command += text + "x".repeat(added - wideBytes);
            missing -= added;
          }
          const storedBytes = Buffer.byteLength(jsonbText(plan));
          expect(storedBytes).toBe(LIMIT + distance);
          const { sandbox } = sandboxAt("/repo");
          await prepareValidationPlan(sandbox, "run-1", plan);
          const read = readValidationPlan({ runId: "run-1", sandbox, secrets: [] });
          if (storedBytes > LIMIT)
            await expect(read).rejects.toMatchObject({
              diagnostic: { failure: "plan_unreadable" },
            });
          else await expect(read).resolves.toEqual(plan);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("the validation plan instructions", () => {
  const command = { command: "pnpm test", key: "tests", reports: [], timeoutSeconds: 60 };
  const check = {
    evidence: [{ kind: "screenshot", required: true }],
    excludedTestIds: [],
    interactions: [],
    key: "page",
    path: "/",
    regionTestId: "page",
    timeoutSeconds: 10,
  };
  const browserPlan = (fields: object) => ({
    browser: [{ ...check, ...fields }],
    commands: [],
    version: 2,
  });
  const report = { key: "report", kind: "report", path: "report.json", required: true };
  const withReports = (reports: object[], fields: object = {}) => ({
    commands: [{ ...command, ...fields, reports }],
    version: 1,
  });
  const LIMITS: Record<string, { plan: (value: number) => unknown; stated: RegExp }> = {
    "browser check excluded test IDs": {
      plan: (value) =>
        browserPlan({ excludedTestIds: Array.from({ length: value }, (_, index) => `x${index}`) }),
      stated: /up to (\d+) excludedTestIds/,
    },
    "browser check interactions": {
      plan: (value) =>
        browserPlan({
          interactions: Array.from({ length: value }, () => ({ action: "click", testId: "a" })),
        }),
      stated: /up to (\d+) interactions/,
    },
    "browser check timeout": {
      plan: (value) => browserPlan({ timeoutSeconds: value }),
      stated: /timeoutSeconds \(1–(\d+)\)/,
    },
    "browser check path": {
      plan: (value) => browserPlan({ path: `/${"a".repeat(value - 1)}` }),
      stated: /starts with `\/` and has at most (\d+) characters/,
    },
    "command and report key together": {
      plan: (value) =>
        withReports([{ ...report, key: "r".repeat(Math.max(1, value - 2)) }], { key: "c" }),
      stated: /each have at most (\d+) characters/,
    },
    "command key with its log": {
      plan: (value) => withReports([], { key: "c".repeat(Math.max(1, value - 4)) }),
      stated: /each have at most (\d+) characters/,
    },
    "command length": {
      plan: (value) => ({ commands: [{ ...command, command: "x".repeat(value) }], version: 1 }),
      stated: /command string must be at most (\d+) characters/,
    },
    "command timeout": {
      plan: (value) => ({ commands: [{ ...command, timeoutSeconds: value }], version: 1 }),
      stated: /each timeout is 1–(\d+) seconds/,
    },
    "number of browser checks": {
      plan: (value) => ({
        browser: Array.from({ length: value }, (_, index) => ({ ...check, key: `page-${index}` })),
        commands: [],
        version: 2,
      }),
      stated: /browser array of 1–(\d+) checks/,
    },
    "number of commands": {
      plan: (value) => ({
        commands: Array.from({ length: value }, (_, index) => ({ ...command, key: `c${index}` })),
        version: 1,
      }),
      stated: /at most (\d+) commands/,
    },
    "number of logs and reports in a plan": {
      plan: (value) => ({
        commands: Array.from({ length: Math.ceil(value / 11) }, (_, index) => ({
          ...command,
          key: `c${index}`,
          reports: Array.from({ length: Math.min(10, value - index * 11 - 1) }, (_, at) => ({
            ...report,
            key: `r${at}`,
          })),
        })),
        version: 1,
      }),
      stated: /plan has at most (\d+) of them/,
    },
    "number of reports": {
      plan: (value) =>
        withReports(Array.from({ length: value }, (_, index) => ({ ...report, key: `r${index}` }))),
      stated: /at most (\d+) reports/,
    },
    "report path": {
      plan: (value) => withReports([{ ...report, path: "p".repeat(value) }]),
      stated: /report path has at most (\d+) characters/,
    },
  };

  // Fix: 01bd65a4 (#1185)
  it.each(Object.entries(LIMITS))(
    "state the largest %s that the plan schema accepts",
    (_, { plan, stated }) => {
      fc.assert(
        fc.property(
          fc.uuid(),
          fc.option(fc.integer({ max: 3_600_000, min: -5_000 }), { nil: undefined }),
          fc.nat(),
          fc.integer({ max: 50, min: 1 }),
          (runId, runwayMs, within, beyond) => {
            const limit = Number(stated.exec(validationPlanInstructions(runId, runwayMs))?.[1]);
            expect(limit).toBeGreaterThan(0);
            const accepts = (value: number) => validationPlanSchema.safeParse(plan(value)).success;
            expect([
              accepts(limit),
              accepts(1 + (within % limit)),
              accepts(limit + 1),
              accepts(limit + beyond),
            ]).toEqual([true, true, false, false]);
          },
        ),
      );
    },
  );

  const PATTERNS: Record<string, { plan: (value: string) => unknown; stated: RegExp }> = {
    "browser check key": {
      plan: (key) => browserPlan({ key }),
      stated: /unique key that matches `(\^[^`]+\$)`/,
    },
    "browser test ID": {
      plan: (regionTestId) => browserPlan({ regionTestId }),
      stated: /test ID matches `(\^[^`]+\$)`/,
    },
    "command key": {
      plan: (key) => withReports([], { key }),
      stated: /command key and report key matches `(\^[^`]+\$)`/,
    },
    "report key": {
      plan: (key) => withReports([{ ...report, key }]),
      stated: /command key and report key matches `(\^[^`]+\$)`/,
    },
  };

  it.each(Object.entries(PATTERNS))(
    "state which %s the plan schema accepts",
    (_, { plan, stated }) => {
      const pattern = new RegExp(stated.exec(validationPlanInstructions("run-1"))?.[1] ?? "(?!)");
      const character = fc.constantFrom(..."aZ09._-/: \n~");
      fc.assert(
        fc.property(
          fc.oneof(
            fc.string({ maxLength: 8, minLength: 1, unit: character }),
            fc.constantFrom("test:unit", "unit tests", "lint/types", "e2e.smoke"),
          ),
          (value) => {
            expect(validationPlanSchema.safeParse(plan(value)).success).toBe(pattern.test(value));
          },
        ),
        { numRuns: 1_000 },
      );
    },
  );

  it("name the report key that every command's log takes", () => {
    expect(validationPlanInstructions("run-1")).toContain("key other than `log`");
    expect(validationPlanSchema.safeParse(withReports([{ ...report, key: "log" }])).success).toBe(
      false,
    );
  });

  it("show credential references that a plan may hold, next to what it refuses", async () => {
    const { sandbox } = sandboxAt("/repo");
    const examples = /only as one variable reference, such as `([^`]+)` or `([^`]+)`/.exec(
      validationPlanInstructions("run-1"),
    );
    for (const reference of examples?.slice(1) ?? ["missing=example"]) {
      const plan = planOf(`API_TOKEN=${reference} pnpm test`);
      await prepareValidationPlan(sandbox, "run-1", plan);
      expect(await readValidationPlan({ runId: "run-1", sandbox, secrets: [] })).toEqual(plan);
    }
    await prepareValidationPlan(sandbox, "run-1", planOf("API_TOKEN=$(cat token) pnpm test"));
    await expect(readValidationPlan({ runId: "run-1", sandbox, secrets: [] })).rejects.toThrow(
      "Validation plan contains sensitive material.",
    );
  });
});
