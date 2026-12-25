import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts: Record<string, string>;
};
const specs = readdirSync("e2e")
  .filter((name) => name.endsWith(".spec.ts"))
  .map((name) => `e2e/${name}`);

/** Specs that need neither sign-in nor a database and still stay out of CI (#1283). */
const leftOut: Record<string, string> = {
  "e2e/concise-copy.spec.ts": "stale against the setup redesign",
  "e2e/metadata-copy.spec.ts": "flaky: tooltips sometimes stay open",
  "e2e/onboarding-step-navigation.spec.ts": "stale against the setup redesign",
  "e2e/pipeline-layout.spec.ts": "stale: the fixture disables New session",
  "e2e/setup-outcomes.spec.ts": "stale against the setup redesign",
};

/** The spec files a shell command gives Playwright, following pnpm scripts. */
function specsRunBy(command: string): string[] {
  return command.split(/&&|\|\||;|\n/).flatMap((part) => {
    const words = part.trim().split(/\s+/);
    const script =
      words[0] === "pnpm" ? scripts[words[1] === "run" ? words[2] : words[1]] : undefined;
    if (script) return specsRunBy(script);
    const at = words.indexOf("playwright");
    return at >= 0 && words[at + 1] === "test"
      ? words.slice(at + 2).filter((word) => word.endsWith(".spec.ts"))
      : [];
  });
}

describe("Playwright specs in CI", () => {
  type Workflow = { jobs: Record<string, { steps?: { run?: string }[] }> };
  const runByCi = new Set(
    readdirSync(".github/workflows")
      .map((name) => parse(readFileSync(join(".github/workflows", name), "utf8")) as Workflow)
      .flatMap((workflow) => Object.values(workflow.jobs))
      .flatMap((job) => job.steps ?? [])
      .flatMap((step) => (step.run ? specsRunBy(step.run) : [])),
  );

  // Fix: 6877ff03 (#1283)
  it("run every spec that needs no sign-in, except benchmarks and the ones left out by name", () => {
    const missing = specs.filter((spec) => {
      const needsSignIn = /from "\.\/helpers\/auth"/.test(readFileSync(spec, "utf8"));
      return (
        !runByCi.has(spec) && !needsSignIn && !spec.endsWith(".benchmark.spec.ts") && !leftOut[spec]
      );
    });
    expect(missing).toEqual([]);
  });

  it("name only specs that exist, and no left-out spec is run or gone", () => {
    expect([...runByCi].filter((spec) => !specs.includes(spec))).toEqual([]);
    expect(
      Object.keys(leftOut).filter((spec) => runByCi.has(spec) || !specs.includes(spec)),
    ).toEqual([]);
  });
});
