import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

import { verifyValidationContract } from "../../../scripts/verify-validation-contract";

const fixturesDirectory = fileURLToPath(
  new URL("../../../test/fixtures/validation-contract", import.meta.url),
);
const workflowsDirectory = fileURLToPath(new URL("../../../.github/workflows", import.meta.url));
const temporaryDirectories: string[] = [];

function createPassingProject() {
  const projectDirectory = mkdtempSync(join(tmpdir(), "wallie-validation-contract-"));
  temporaryDirectories.push(projectDirectory);
  cpSync(resolve(fixturesDirectory, "passing"), projectDirectory, { recursive: true });
  for (const file of ["lint-and-format.yml", "test.yml"]) {
    cpSync(resolve(workflowsDirectory, file), join(projectDirectory, ".github/workflows", file));
  }
  return projectDirectory;
}

function verifyFixture(name: "missing-script" | "passing" | "workflow-drift") {
  const projectDirectory = createPassingProject();
  if (name !== "passing") {
    cpSync(resolve(fixturesDirectory, name), projectDirectory, {
      force: true,
      recursive: true,
    });
  }
  return verifyValidationContract(projectDirectory);
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe("validation contract verifier", () => {
  it("accepts the exact package and workflow contract", () => {
    expect(verifyFixture("passing")).toEqual([]);
  });

  it("rejects workflow drift with a direct repair", () => {
    expect(verifyFixture("workflow-drift")).toContain(
      '.github/workflows/test.yml drifted from its approved exact shape. Restore the direct "pnpm test" delegation and approved trigger, permissions, job, and step controls; update the explicit contract only when that required check intentionally changes.',
    );
  });

  it.each(["if", "continue-on-error"])("rejects a database gate bypass using %s", (control) => {
    const projectDirectory = createPassingProject();
    const workflowPath = join(projectDirectory, ".github/workflows/test.yml");
    const workflow = parse(readFileSync(workflowPath, "utf8"));
    workflow.jobs["database-tests"][control] = control === "if" ? "false" : true;
    writeFileSync(workflowPath, stringify(workflow));
    expect(verifyValidationContract(projectDirectory)).toContain(
      '.github/workflows/test.yml drifted from its approved exact shape. Restore the direct "pnpm test" delegation and approved trigger, permissions, job, and step controls; update the explicit contract only when that required check intentionally changes.',
    );
  });

  it("rejects a missing package script with its exact repair", () => {
    expect(verifyFixture("missing-script")).toContain(
      'Validation contract references missing package script "typecheck". Restore "typecheck" in package.json#scripts with command "node --max-old-space-size=8192 node_modules/typescript/bin/tsc --noEmit".',
    );
  });

  it("keeps the TLA+ model check classified as environment-dependent", () => {
    const projectDirectory = createPassingProject();
    const packagePath = join(projectDirectory, "package.json");
    const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
    delete packageJson.scripts["check:tla"];
    writeFileSync(packagePath, JSON.stringify(packageJson));
    expect(verifyValidationContract(projectDirectory)).toContain(
      'environment-dependent validation references missing package script "check:tla". Restore "check:tla" in package.json#scripts or deliberately update its explicit classification.',
    );
  });

  it.each(["if", "continue-on-error"])(
    "rejects a continuity fixture bypass using %s",
    (control) => {
      const projectDirectory = createPassingProject();
      const workflowPath = join(projectDirectory, ".github/workflows/test.yml");
      const workflow = parse(readFileSync(workflowPath, "utf8"));
      const fixture = workflow.jobs["database-checks"].steps.find(
        (step: { run?: string }) => step.run === "pnpm check:continuity",
      );
      fixture[control] = control === "if" ? "false" : true;
      writeFileSync(workflowPath, stringify(workflow));
      expect(
        verifyValidationContract(projectDirectory).some((error) =>
          error.includes("approved exact shape"),
        ),
      ).toBe(true);
    },
  );

  // Branch protection on main requires these status-check contexts by exact
  // job name. A renamed job or a `name:` override would block every merge.
  it.each([
    ["lint-and-format.yml", "lint-and-format"],
    ["test.yml", "test"],
    ["test.yml", "route-budgets"],
    ["test.yml", "database-tests"],
    ["test.yml", "cloudflare-worker"],
  ])("keeps the required %s check named %s", (file, jobName) => {
    const workflow = readLiveWorkflow(file);
    expect(workflow.jobs[jobName]).toBeDefined();
    expect(workflow.jobs[jobName].name).toBeUndefined();
  });

  it("gates the required test check on every unit test shard", () => {
    const { jobs } = readLiveWorkflow("test.yml");
    expect(jobs["test-shard"].strategy.matrix.shard).toEqual([1, 2, 3, 4, 5]);
    expect(jobs["test-shard"].steps.at(-1).run).toBe("pnpm test --shard=${{ matrix.shard }}/5");
    expect(jobs.test).toMatchObject({ needs: "test-shard", if: "always()" });
    expect(jobs.test.steps[0].env.SHARD_RESULT).toBe("${{ needs.test-shard.result }}");
  });

  it.each<[string, (jobs: WorkflowJobs) => void]>([
    ["skipping the aggregate on cancellation", (jobs) => (jobs.test.if = "${{ !cancelled() }}")],
    ["dropping the shard dependency", (jobs) => delete jobs.test.needs],
    ["tolerating shard failure", (jobs) => (jobs["test-shard"]["continue-on-error"] = true)],
    ["dropping a shard", (jobs) => (jobs["test-shard"].strategy.matrix.shard = [1, 2, 3, 4])],
  ])("rejects a unit test gate bypass by %s", (_description, mutate) => {
    expect(mutatedFixtureErrors("test.yml", mutate)).toContain(
      '.github/workflows/test.yml drifted from its approved exact shape. Restore the direct "pnpm test" delegation and approved trigger, permissions, job, and step controls; update the explicit contract only when that required check intentionally changes.',
    );
  });

  it("gates the required lint-and-format check on both fast validation jobs", () => {
    const { jobs } = readLiveWorkflow("lint-and-format.yml");
    expect(jobs["lint-and-format"]).toMatchObject({
      needs: ["formatting-and-lint", "types-and-boundaries"],
      if: "always()",
    });
  });

  it.each<[string, (jobs: WorkflowJobs) => void]>([
    [
      "skipping the aggregate on cancellation",
      (jobs) => (jobs["lint-and-format"].if = "${{ !cancelled() }}"),
    ],
    [
      "dropping the types dependency",
      (jobs) => (jobs["lint-and-format"].needs = ["formatting-and-lint"]),
    ],
    [
      "tolerating a lint failure",
      (jobs) => (jobs["formatting-and-lint"]["continue-on-error"] = true),
    ],
  ])("rejects a fast validation gate bypass by %s", (_description, mutate) => {
    expect(
      mutatedFixtureErrors("lint-and-format.yml", mutate).some((error) =>
        error.includes("lint-and-format.yml drifted"),
      ),
    ).toBe(true);
  });

  it("gates the required database-tests check on every pgTAP shard and the database checks", () => {
    const { jobs } = readLiveWorkflow("test.yml");
    expect(jobs["database-test-shard"].strategy.matrix.shard).toEqual([1, 2, 3, 4, 5]);
    expect(
      jobs["database-test-shard"].steps.some(
        (step: { run?: string }) =>
          step.run === "pnpm check:db-tests --shard ${{ matrix.shard }}/5",
      ),
    ).toBe(true);
    expect(jobs["database-tests"]).toMatchObject({
      needs: ["database-test-shard", "database-checks"],
      if: "always()",
    });
    expect(jobs["database-tests"].steps[0].env).toEqual({
      SHARD_RESULT: "${{ needs.database-test-shard.result }}",
      CHECKS_RESULT: "${{ needs.database-checks.result }}",
    });
  });

  it.each<[string, (jobs: WorkflowJobs) => void]>([
    [
      "skipping the aggregate on cancellation",
      (jobs) => (jobs["database-tests"].if = "${{ !cancelled() }}"),
    ],
    [
      "dropping the checks dependency",
      (jobs) => (jobs["database-tests"].needs = ["database-test-shard"]),
    ],
    [
      "tolerating shard failure",
      (jobs) => (jobs["database-test-shard"]["continue-on-error"] = true),
    ],
    [
      "dropping a shard",
      (jobs) => (jobs["database-test-shard"].strategy.matrix.shard = [1, 2, 3, 4]),
    ],
    [
      "running the whole suite in one shard",
      (jobs) => {
        const step = jobs["database-test-shard"].steps.find((candidate: { run?: string }) =>
          candidate.run?.startsWith("pnpm check:db-tests"),
        );
        step.run = "pnpm check:db-tests --shard 1/5";
      },
    ],
  ])("rejects a database test gate bypass by %s", (_description, mutate) => {
    expect(mutatedFixtureErrors("test.yml", mutate)).toContain(
      '.github/workflows/test.yml drifted from its approved exact shape. Restore the direct "pnpm test" delegation and approved trigger, permissions, job, and step controls; update the explicit contract only when that required check intentionally changes.',
    );
  });

  it("runs each fast validation command as an independent step", () => {
    const { jobs } = readLiveWorkflow("lint-and-format.yml");
    const fastSteps = ["formatting-and-lint", "types-and-boundaries"].flatMap((job) =>
      jobs[job].steps.slice(4).filter((step: { run?: string }) => step.run),
    );
    const packageJson = JSON.parse(
      readFileSync(resolve(fixturesDirectory, "passing/package.json"), "utf8"),
    );
    // Cache options do not change which command a step runs.
    const command = (step: { run: string }) => step.run.replace(/ --cache .*$/, "");
    expect(fastSteps.map(command).join(" && ")).toBe(packageJson.scripts["check:fast"]);
    for (const step of fastSteps) {
      expect(step.if).toBe("${{ !cancelled() && steps.install.outcome == 'success' }}");
    }
  });

  it.each(["check:privileged-imports", "check:trusted-prompts"])(
    "rejects dropping the %s CI step",
    (script) => {
      const errors = mutatedFixtureErrors("lint-and-format.yml", (jobs) => {
        const steps = jobs["types-and-boundaries"].steps;
        jobs["types-and-boundaries"].steps = steps.filter(
          (step: { run?: string }) => step.run !== `pnpm ${script}`,
        );
      });
      expect(errors.some((error) => error.includes("lint-and-format.yml drifted"))).toBe(true);
    },
  );

  it("checks out full history so check:migrations can diff against the merge-base", () => {
    const { jobs } = readLiveWorkflow("lint-and-format.yml");
    expect(jobs["formatting-and-lint"].steps[0]).toMatchObject({
      uses: "actions/checkout@v4",
      with: { "fetch-depth": 0 },
    });
    expect(
      mutatedFixtureErrors("lint-and-format.yml", (mutated) => {
        delete mutated["formatting-and-lint"].steps[0].with;
      }).some((error) => error.includes("lint-and-format.yml drifted")),
    ).toBe(true);
  });

  it("runs module layering then knip at the end of the fast validation profile", () => {
    const { jobs } = readLiveWorkflow("lint-and-format.yml");
    const guard = "${{ !cancelled() && steps.install.outcome == 'success' }}";
    expect(jobs["types-and-boundaries"].steps.slice(-2)).toEqual([
      { name: "Check module layering", if: guard, run: "pnpm check:deps" },
      { name: "Check unused files, dependencies and exports", if: guard, run: "pnpm check:unused" },
    ]);
    expect(
      mutatedFixtureErrors("lint-and-format.yml", (mutated) => {
        mutated["types-and-boundaries"].steps.splice(-2, 1);
      }).some((error) => error.includes("lint-and-format.yml drifted")),
    ).toBe(true);
  });

  it("rejects a module layering check that skips the runtime reachability pass", () => {
    const projectDirectory = createPassingProject();
    const packagePath = join(projectDirectory, "package.json");
    const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
    packageJson.scripts["check:deps"] = packageJson.scripts["check:deps"].split(" && ")[0];
    writeFileSync(packagePath, JSON.stringify(packageJson));
    expect(verifyValidationContract(projectDirectory)).toContain(
      'Package script "check:deps" drifted from the approved validation contract. Restore its exact non-mutating command: "depcruise src cloudflare --config .dependency-cruiser.mjs --ignore-known .dependency-cruiser-known-violations.json && depcruise src/worker/index.ts cloudflare/index.ts --config .dependency-cruiser-runtime.mjs".',
    );
  });

  it.each(["if", "continue-on-error"])("rejects a fast validation bypass using %s", (control) => {
    const errors = mutatedFixtureErrors("lint-and-format.yml", (jobs) => {
      const typecheck = jobs["types-and-boundaries"].steps.find(
        (step: { run?: string }) => step.run === "pnpm typecheck",
      );
      typecheck[control] = control === "if" ? "false" : true;
    });
    expect(errors.some((error) => error.includes("lint-and-format.yml drifted"))).toBe(true);
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed workflow YAML
type WorkflowJobs = Record<string, any>;

function readLiveWorkflow(file: string): { jobs: WorkflowJobs } {
  return parse(readFileSync(resolve(workflowsDirectory, file), "utf8"));
}

function mutatedFixtureErrors(file: string, mutate: (jobs: WorkflowJobs) => void) {
  const projectDirectory = createPassingProject();
  const workflowPath = join(projectDirectory, ".github/workflows", file);
  const workflow = parse(readFileSync(workflowPath, "utf8"));
  mutate(workflow.jobs);
  writeFileSync(workflowPath, stringify(workflow));
  return verifyValidationContract(projectDirectory);
}
