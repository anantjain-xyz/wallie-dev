import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  analyzeTrustedPrompts,
  normalizeExpressionText,
  type TrustedPromptConfig,
} from "../../../scripts/verify-trusted-prompts";

const fixtureRoot = resolve(process.cwd(), "test/fixtures/trusted-prompts");

function verifyFixture(fixture: string, sources: TrustedPromptConfig["sources"]) {
  return analyzeTrustedPrompts({
    config: { promptSafetyModule: "prompt-safety.ts", sourceRoots: [`cases/${fixture}`], sources },
    projectRoot: fixtureRoot,
    tsconfigPath: "tsconfig.json",
  }).diagnostics;
}

const allowedPolicy = "cases/allowed/policy.ts";

describe("trusted prompt source verifier", () => {
  it("accepts literals, static consts, and allowlisted expressions in an allowed module", () => {
    expect(
      verifyFixture("allowed", {
        "wallie.policy": {
          modules: [allowedPolicy],
          trustedExpressions: [
            { expression: "input.sha", module: allowedPolicy, reason: "Validated hex SHA." },
          ],
        },
      }),
    ).toEqual([]);
  });

  it("rejects a non-allowlisted expression even in an allowed module", () => {
    const diagnostics = verifyFixture("allowed", {
      "wallie.policy": { modules: [allowedPolicy] },
    });

    expect(diagnostics).toEqual([
      expect.objectContaining({ code: "untrusted-value", line: 14, module: allowedPolicy }),
    ]);
    expect(diagnostics[0]?.message).toContain("`input.sha`");
  });

  it("rejects session data marked as trusted, including through a local const", () => {
    const runner = "cases/session-prompt/runner.ts";
    const diagnostics = verifyFixture("session-prompt", { x: { modules: [runner] } });

    expect(diagnostics.map(({ code, line }) => [code, line])).toEqual([
      ["untrusted-value", 4],
      ["untrusted-value", 9],
    ]);
    expect(diagnostics[0]?.message).toContain("marks `session.prompt` (cases/session-prompt/");
    expect(diagnostics[0]?.message).toContain("untrustedPromptValue()");
  });

  it("rejects an allowed source minted from a module that is not mapped to it", () => {
    const diagnostics = verifyFixture("disallowed-module", {
      "wallie.policy": { modules: ["cases/disallowed-module/allowed.ts"] },
    });

    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "disallowed-module",
        module: "cases/disallowed-module/other.ts",
        source: "wallie.policy",
      }),
    ]);
  });

  it("rejects a source missing from the mapping", () => {
    expect(verifyFixture("disallowed-module", {})).toEqual([
      expect.objectContaining({
        code: "unmapped-source",
        module: "cases/disallowed-module/allowed.ts",
      }),
      expect.objectContaining({
        code: "unmapped-source",
        module: "cases/disallowed-module/other.ts",
      }),
    ]);
  });

  it("rejects aliasing, namespace access, and re-exports of trustedPromptValue", () => {
    const diagnostics = verifyFixture("indirect", {
      "wallie.policy": { modules: ["cases/indirect/alias.ts"] },
    });

    expect(diagnostics.map(({ code, line }) => [code, line])).toEqual([
      ["indirect-reference", 2],
      ["indirect-reference", 4],
      ["indirect-reference", 8],
    ]);
  });

  it("rejects dynamic imports of the prompt-safety module and checks calls through element access", () => {
    const runner = "cases/dynamic-access/runner.ts";
    const diagnostics = verifyFixture("dynamic-access", {
      "wallie.policy": { modules: [runner] },
    });

    expect(diagnostics.map(({ code, line }) => [code, line])).toEqual([
      ["indirect-reference", 4],
      ["untrusted-value", 5],
      ["indirect-reference", 9],
      ["untrusted-value", 13],
      ["indirect-reference", 13],
    ]);
  });

  it("rejects a const array that is mutated, passed on, escapes through a shorthand, or is exported, but not one whose length is only read", () => {
    const runner = "cases/mutated-array/runner.ts";
    const diagnostics = verifyFixture("mutated-array", {
      "wallie.policy": { modules: [runner] },
    });

    expect(diagnostics.map(({ code, line }) => [code, line])).toEqual([
      ["untrusted-value", 10],
      ["untrusted-value", 16],
      ["untrusted-value", 22],
      ["untrusted-value", 26],
      ["untrusted-value", 36],
      ["untrusted-value", 43],
      ["untrusted-value", 47],
    ]);
  });

  it("checks a runtime directory that its tsconfig leaves out, skipping its tests", () => {
    const verifyRuntime = (additionalProgramRoots?: readonly string[]) =>
      analyzeTrustedPrompts({
        config: {
          additionalProgramRoots,
          promptSafetyModule: "prompt-safety.ts",
          sourceRoots: ["separate-runtime"],
          sources: { "agent.prompt": { modules: ["separate-runtime/worker.ts"] } },
        },
        projectRoot: fixtureRoot,
        tsconfigPath: "tsconfig.json",
      }).diagnostics;

    expect(verifyRuntime(["separate-runtime"])).toEqual([
      expect.objectContaining({
        code: "untrusted-value",
        line: 4,
        module: "separate-runtime/worker.ts",
      }),
    ]);
    // Outside the program the call is invisible, and the mapped module is reported as stale.
    expect(verifyRuntime().map(({ code }) => code)).toEqual(["stale-config-entry"]);
  });

  it("applies an allowlisted expression only in the module it was approved for", () => {
    const policy = "cases/cross-module/policy.ts";
    const diagnostics = verifyFixture("cross-module", {
      "wallie.policy": {
        modules: [policy],
        trustedExpressions: [{ expression: "input.sha", module: policy, reason: "Validated SHA." }],
      },
    });

    expect(diagnostics.map(({ code, line, module }) => [code, line, module])).toEqual([
      ["untrusted-value", 5, policy],
    ]);
    expect(diagnostics[0]?.message).toContain("cases/cross-module/source.ts:4");
  });

  it("rejects a namespace re-export of the prompt-safety module", () => {
    expect(verifyFixture("namespace-reexport", {})).toEqual([
      expect.objectContaining({
        code: "indirect-reference",
        line: 1,
        module: "cases/namespace-reexport/barrel.ts",
      }),
    ]);
  });

  it("rejects a computed source", () => {
    expect(verifyFixture("computed-source", {})).toEqual([
      expect.objectContaining({ code: "non-literal-source", line: 4 }),
    ]);
  });

  it("fails on stale modules and expressions", () => {
    const diagnostics = verifyFixture("allowed", {
      "wallie.policy": {
        modules: [allowedPolicy, "cases/allowed/removed.ts"],
        trustedExpressions: [
          { expression: "input.sha", module: allowedPolicy, reason: "Validated hex SHA." },
          { expression: "input.gone", module: allowedPolicy, reason: "Removed." },
        ],
      },
      "wallie.unused": { modules: [allowedPolicy] },
    });

    expect(diagnostics.map(({ code, module }) => [code, module])).toEqual([
      ["stale-config-entry", "cases/allowed/removed.ts"],
      ["stale-config-entry", allowedPolicy],
      ["stale-config-entry", allowedPolicy],
    ]);
    expect(diagnostics.every(({ message }) => message.includes("Remove it from"))).toBe(true);
  });

  it("reports each call site's unresolved expressions for config generation", () => {
    const { callSites } = analyzeTrustedPrompts({
      config: {
        promptSafetyModule: "prompt-safety.ts",
        sourceRoots: ["cases/allowed"],
        sources: {},
      },
      projectRoot: fixtureRoot,
      tsconfigPath: "tsconfig.json",
    });

    expect(callSites).toEqual([
      { line: 6, module: allowedPolicy, source: "wallie.policy", unresolved: [] },
      { line: 7, module: allowedPolicy, source: "wallie.policy", unresolved: [] },
      { line: 14, module: allowedPolicy, source: "wallie.policy", unresolved: ["input.sha"] },
    ]);
  });

  it("normalizes formatting in expression text", () => {
    expect(normalizeExpressionText("format(\n  runId,\n  handoff,\n)")).toBe(
      "format(runId, handoff)",
    );
  });
});
