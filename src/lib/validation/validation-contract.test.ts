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
