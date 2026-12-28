import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { latestRoutine } from "../../../test/support/migration-sql";

import {
  instrumentPgTapFile,
  oracleAssertion,
  parseOracleDirectives,
  runtimeInvariantChecks,
} from "./invariant-oracle";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const testsRoot = join(root, "supabase/tests");

/**
 * Every pgTAP file that opts out of part of the runtime invariant oracle. Keep
 * this list short: prefer a fixture that reaches its state through the
 * lifecycle RPCs. Each file states its reason on its invariant-oracle line.
 */
const expectedOptOuts: Record<string, string> = {
  "atomic_approval_handoff.sql": "allow NoReviewWhileGenerating",
  "benchmark_trial_production_exclusions.sql": "allow NoStrandedInProgress",
  "blocking_review_consistency.sql": "allow FrozenHasNoWork",
  "canonical_session_queue.sql": "allow NoReviewWhileGenerating, ReviewHasArtifact",
  "checkpoint_cleanup.sql": "allow OverdueCheckpointPublication",
  "checkpoint_publication.sql": "allow NoStrandedInProgress, RunningRunHasRunningJob",
  "execution_ownership.sql": "allow NoStrandedInProgress",
  "factory_benchmark_schedules.sql": "allow NoStrandedInProgress",
  "factory_github_connector_conversations.sql": "allow FrozenHasNoWork",
  "factory_improvement_outcomes.sql": "allow FrozenHasNoWork",
  "factory_linear_connector_linked_outcomes.sql": "allow FrozenHasNoWork",
  "factory_mcp_manifests.sql": "allow NoStrandedInProgress",
  "factory_throughput_attribution.sql": "allow NoStrandedInProgress",
  "factory_workflow_route_decisions.sql": "allow FrozenHasNoWork",
  "ordered_run_events.sql": "allow NoStrandedInProgress, RunningRunHasRunningJob",
  "retention_invariants.sql": "allow RunningRunHasRunningJob, SuccessJobHasSuccessRun",
  "routing_evidence_follows_renamed_stage.sql": "allow NoStrandedInProgress",
  "routing_rule_receipts.sql": "allow NoStrandedInProgress",
  "runtime_invariant_violations.sql": "skip",
  "session_attempt_manifests.sql": "allow NoStrandedInProgress, RunningRunHasRunningJob",
  "session_command_target_invariants.sql": "allow FrozenHasNoWork",
  "session_enqueue_active_status_invariants.sql":
    "allow RunningRunHasRunningJob, SuccessJobHasSuccessRun",
  "session_runnable_phase_invariants.sql": "allow ReviewHasArtifact",
  "stage_aware_routing_execution.sql": "allow NoStrandedInProgress, SuccessJobHasSuccessRun",
  "stage_aware_routing_inspection.sql": "allow NoStrandedInProgress",
  "stage_routing_admission.sql": "allow NoStrandedInProgress",
  "stall_recovery_invariants.sql": "allow RetryLimitExceeded",
};

function pgTapFiles(): string[] {
  return readdirSync(testsRoot)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

const noPlanFile = [
  "begin;",
  "select no_plan();",
  "select ok(true, 'one');",
  "select * from finish();",
  "rollback;",
  "",
].join("\n");

describe("instrumentPgTapFile", () => {
  it("records a baseline on line 1 and asserts the oracle before finish()", () => {
    const generated = instrumentPgTapFile(noPlanFile, "example.sql");
    const lines = generated.split("\n");
    expect(lines[0]).toMatch(/^create temp table invariant_oracle_baseline as select .*;/);
    expect(lines[1]).toBe("begin;");
    const assertionAt = generated.indexOf("select is_empty($invariant_oracle$");
    expect(assertionAt).toBeGreaterThan(generated.indexOf("select ok(true, 'one');"));
    expect(assertionAt).toBeLessThan(generated.indexOf("select * from finish();"));
    expect(generated).toContain("reset role;");
    expect(generated.endsWith("select * from finish();\nrollback;\n")).toBe(true);
  });

  it("raises a literal plan by one for the extra assertion", () => {
    const generated = instrumentPgTapFile(
      noPlanFile.replace("select no_plan();", "select plan(8);"),
      "planned.sql",
    );
    expect(generated).toContain("select plan(9);");
    expect(generated).not.toContain("select plan(8);");
  });

  it("ignores allowed checks and keeps every other check", () => {
    const generated = instrumentPgTapFile(
      `-- invariant-oracle: allow ReviewHasArtifact, FrozenHasNoWork -- legacy review rows\n${noPlanFile}`,
      "allowed.sql",
    );
    expect(generated).toContain(
      "violation.check_name <> all (array['ReviewHasArtifact', 'FrozenHasNoWork']::text[])",
    );
    expect(oracleAssertion([])).toContain("violation.check_name <> all (array[]::text[])");
  });

  it("runs a skipped file unchanged", () => {
    const skipped = `-- invariant-oracle: skip -- builds violating rows on purpose\n${noPlanFile}`;
    expect(instrumentPgTapFile(skipped, "skipped.sql")).toBe(skipped);
  });

  it.each([
    ["-- invariant-oracle: allow ReviewHasArtifact", "malformed"],
    ["-- invariant-oracle: allow NotACheck -- reason", "unknown invariant check NotACheck"],
    ["-- invariant-oracle: skip", "malformed"],
    [
      "-- invariant-oracle: allow OneActiveJob -- a\n-- invariant-oracle: allow OneActiveJob -- b",
      "allowed twice",
    ],
    [
      "-- invariant-oracle: skip -- a\n-- invariant-oracle: allow OneActiveJob -- b",
      "cannot be combined",
    ],
  ])("rejects %j", (directive, message) => {
    expect(() => instrumentPgTapFile(`${directive}\n${noPlanFile}`, "bad.sql")).toThrow(message);
  });

  it("requires exactly one finish() line and one plan", () => {
    expect(() =>
      instrumentPgTapFile(noPlanFile.replace("select * from finish();", ""), "a.sql"),
    ).toThrow("exactly one line");
    expect(() => instrumentPgTapFile(`${noPlanFile}select * from finish();\n`, "b.sql")).toThrow(
      "found 2",
    );
    expect(() => instrumentPgTapFile(noPlanFile.replace("select no_plan();", ""), "c.sql")).toThrow(
      "select plan(<number>);",
    );
  });
});

describe("pgTAP suite", () => {
  it("instruments every pgTAP file", () => {
    for (const name of pgTapFiles()) {
      const sql = readFileSync(join(testsRoot, name), "utf8");
      expect(() => instrumentPgTapFile(sql, name), name).not.toThrow();
    }
  });

  it("keeps the opt-out inventory explicit", () => {
    const optOuts = Object.fromEntries(
      pgTapFiles().flatMap((name) => {
        const directives = parseOracleDirectives(readFileSync(join(testsRoot, name), "utf8"), name);
        if (directives.skip !== null) return [[name, "skip"]];
        if (directives.allowed.size === 0) return [];
        return [[name, `allow ${[...directives.allowed.keys()].sort().join(", ")}`]];
      }),
    );
    expect(optOuts).toEqual(expectedOptOuts);
  });

  it("names exactly the checks the latest migration defines", () => {
    const { body } = latestRoutine("internal.runtime_invariant_violations");
    const names = [...body.matchAll(/^\s*select '([A-Za-z]+)', /gm)].map((match) => match[1]);
    expect(names).toEqual([...runtimeInvariantChecks]);
  });
});
