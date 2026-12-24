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
  const LIMITS: Record<string, { plan: (value: number) => unknown; stated: RegExp }> = {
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
    "command length": {
      plan: (value) => ({ commands: [{ ...command, command: "x".repeat(value) }], version: 1 }),
      stated: /command string must be at most (\d+) characters/,
    },
    "command timeout": {
      plan: (value) => ({ commands: [{ ...command, timeoutSeconds: value }], version: 1 }),
      stated: /each timeout is 1–(\d+) seconds/,
    },
    "number of commands": {
      plan: (value) => ({
        commands: Array.from({ length: value }, (_, index) => ({ ...command, key: `c${index}` })),
        version: 1,
      }),
      stated: /at most (\d+) commands/,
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
});
