import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { z } from "zod";

import {
  modelRoutingPolicySchema,
  type ModelRoutingConfiguration,
  type ModelRoutingPolicy,
} from "@/lib/model-routing/contracts";
import type { Database } from "@/lib/supabase/database.types";

import { ImprovementDiff } from "./improvement-diff";

const id = (suffix: number) => `63900000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const target: ModelRoutingConfiguration = {
  agentId: id(1),
  definitionRevisionId: id(2),
  experimentId: id(3),
  qualificationId: id(4),
  modelKey: "openai/gpt-5.6-sol",
  harness: "codex",
  workerRuntime: "node",
};
const backup = { ...target, modelKey: "openai/gpt-5.6-luna" };
const taskClassId = id(5);

const constraints: ModelRoutingPolicy["rules"][number]["constraints"] = {
  qualityFloorBps: 9000,
  maxMeanCostUsd: null,
  maxLatencyMs: null,
  minResolvedTrials: 2,
  minConfidenceBps: null,
};

type PolicyInput = z.input<typeof modelRoutingPolicySchema>;
const maintenance = { id: taskClassId, slug: "maintenance", name: "Maintenance" };

/** A saved policy with one maintenance rule; everything it doesn't cover escalates. */
function policyJson({
  rule = {},
  taskClasses = [maintenance],
  onUnmatched = { kind: "escalate" },
}: {
  rule?: Partial<PolicyInput["rules"][number]>;
  taskClasses?: PolicyInput["taskClasses"];
  onUnmatched?: PolicyInput["onUnmatched"];
} = {}) {
  return JSON.stringify(
    modelRoutingPolicySchema.parse({
      version: 1,
      taskClasses,
      rules: [
        {
          id: id(6),
          taskClassId,
          configuration: target,
          constraints,
          onUnavailable: { kind: "escalate" },
          ...rule,
        },
      ],
      onUnmatched,
    }),
  );
}

async function renderRoutingDiff(
  before: string,
  after: string,
  tables: Record<string, unknown[]> = {},
) {
  const supabase = createClient<Database>("https://fixture.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const table = url.pathname.split("/").pop() ?? "";
        if (table in tables) return Response.json(tables[table]);
        return Response.json(
          table === "factory_agents" ? [{ id: target.agentId, name: "Review agent" }] : [],
        );
      },
    },
  });
  const html = renderToStaticMarkup(
    await ImprovementDiff({
      proposal: {
        base: { activationNumber: 1, revisionId: id(2), digest: "a".repeat(64) },
        baseCurrent: true,
        candidate: { revisionId: id(7), digest: "b".repeat(64), definitionJson: "{}" },
        diff: {
          fields: [{ label: "Model routing policy", before, after }],
          stages: [],
        },
      },
      scope: { supabase, workspaceId: id(8), factoryId: id(9) },
    }),
  );
  const [readable] = html.split("<details");
  const [beforeHtml, afterHtml] = readable.split("Proposed configuration");
  return { html, before: beforeHtml, after: afterHtml };
}

it.each(["primary", "fallback"] as const)(
  "shows a runtime-only change in the readable %s target",
  async (changedTarget) => {
    const policy = (workerRuntime: ModelRoutingConfiguration["workerRuntime"]) =>
      policyJson({
        rule: {
          configuration: changedTarget === "primary" ? { ...target, workerRuntime } : target,
          onUnavailable: {
            kind: "fallback",
            configuration: changedTarget === "fallback" ? { ...backup, workerRuntime } : backup,
          },
        },
      });
    const { before, after } = await renderRoutingDiff(policy("node"), policy("workerd"));
    const label = changedTarget === "primary" ? target.modelKey : `Fallback: ${backup.modelKey}`;
    expect(before).toContain(`${label} · codex · Node.js · Review agent`);
    expect(after).toContain(`${label} · codex · Cloudflare Workers · Review agent`);
  },
);

it("shows changed task classes when routing rules are unchanged", async () => {
  const unchangedTaskClassId = id(10);
  const policy = (name: string) =>
    policyJson({
      taskClasses: [
        { ...maintenance, name },
        { id: unchangedTaskClassId, slug: "docs", name: "Documentation" },
      ],
    });
  const { html, before, after } = await renderRoutingDiff(
    policy("Maintenance"),
    policy("Bug triage"),
  );
  expect(before).toContain("Task class: Maintenance · maintenance");
  expect(after).toContain("Task class: Bug triage · maintenance");
  expect(html).not.toContain("Documentation");
  expect(html).not.toContain("Routing policy changed.");
});

it("shows changed rule constraints while keeping target labels", async () => {
  const { html, before, after } = await renderRoutingDiff(
    policyJson(),
    policyJson({
      rule: {
        constraints: {
          qualityFloorBps: 9500,
          maxMeanCostUsd: 0.75,
          maxLatencyMs: 2500,
          minResolvedTrials: 5,
          minConfidenceBps: 9000,
        },
      },
    }),
  );
  expect(before).toContain(
    `${target.modelKey} · codex · Node.js · Review agent · Definition revision unavailable · Benchmark unavailable · Qualification unavailable · quality ≥ 90%, trials ≥ 2`,
  );
  expect(after).toContain(
    `${target.modelKey} · codex · Node.js · Review agent · Definition revision unavailable · Benchmark unavailable · Qualification unavailable · quality ≥ 95%, trials ≥ 5, mean cost ≤ $0.75, p95 latency ≤ 2500 ms, confidence ≥ 90%`,
  );
  expect(html).not.toContain(taskClassId);
  expect(html).not.toContain(target.agentId);
});

it("includes task-class slugs in rule labels when classes share a name", async () => {
  const secondTaskClassId = id(11);
  const policy = (assignedTaskClassId: string) =>
    policyJson({
      rule: { taskClassId: assignedTaskClassId },
      taskClasses: [
        { id: taskClassId, slug: "maintenance-fast", name: "Maintenance" },
        { id: secondTaskClassId, slug: "maintenance-deep", name: "Maintenance" },
      ],
    });
  const { html, before, after } = await renderRoutingDiff(
    policy(taskClassId),
    policy(secondTaskClassId),
  );
  expect(before).toContain(`Maintenance (maintenance-fast) · ${target.modelKey}`);
  expect(after).toContain(`Maintenance (maintenance-deep) · ${target.modelKey}`);
  expect(html).not.toContain(taskClassId);
  expect(html).not.toContain(secondTaskClassId);
});

it("distinguishes changes to experimentId, qualificationId, and scorerRevisionId", async () => {
  const nextExperimentId = id(12);
  const nextQualificationId = id(13);
  const beforeScorerId = id(14);
  const afterScorerId = id(15);
  const beforePolicy = policyJson({
    rule: { configuration: { ...target, scorerRevisionId: beforeScorerId } },
  });
  const afterPolicy = policyJson({
    rule: {
      configuration: {
        ...target,
        experimentId: nextExperimentId,
        qualificationId: nextQualificationId,
        scorerRevisionId: afterScorerId,
      },
    },
  });

  const resolved = await renderRoutingDiff(beforePolicy, afterPolicy, {
    factory_benchmark_experiments: [
      {
        id: target.experimentId,
        created_at: "2026-11-29T10:00:00Z",
        factory_benchmark_suite_revisions: { name: "Core suite", revision_number: 1 },
      },
      {
        id: nextExperimentId,
        created_at: "2026-11-30T14:30:00Z",
        factory_benchmark_suite_revisions: { name: "Core suite", revision_number: 2 },
      },
    ],
    sandbox_capability_checks: [
      { id: target.qualificationId, checked_at: "2026-11-29T09:55:00Z" },
      { id: nextQualificationId, checked_at: "2026-11-30T14:15:00Z" },
    ],
    factory_scorer_revisions: [
      { id: beforeScorerId, revision_number: 1, factory_scorers: { name: "Accuracy" } },
      { id: afterScorerId, revision_number: 2, factory_scorers: { name: "Accuracy" } },
    ],
  });
  expect(resolved.before).toContain("Benchmark: Core suite v1 (Nov 29, 2026, 10:00 AM UTC)");
  expect(resolved.before).toContain("Qualification checked Nov 29, 2026, 9:55 AM UTC");
  expect(resolved.before).toContain("Scorer: Accuracy · Revision 1");
  expect(resolved.after).toContain("Benchmark: Core suite v2 (Nov 30, 2026, 2:30 PM UTC)");
  expect(resolved.after).toContain("Qualification checked Nov 30, 2026, 2:15 PM UTC");
  expect(resolved.after).toContain("Scorer: Accuracy · Revision 2");
  expect(resolved.html).not.toContain(target.experimentId);
  expect(resolved.html).not.toContain(nextExperimentId);
  expect(resolved.html).not.toContain(target.qualificationId);
  expect(resolved.html).not.toContain(nextQualificationId);

  const unavailable = await renderRoutingDiff(beforePolicy, afterPolicy);
  expect(unavailable.before).toContain("Benchmark unavailable (#1)");
  expect(unavailable.before).toContain("Qualification unavailable (#1)");
  expect(unavailable.before).toContain("Scorer: Scorer unavailable (#1)");
  expect(unavailable.after).toContain("Benchmark unavailable (#2)");
  expect(unavailable.after).toContain("Qualification unavailable (#2)");
  expect(unavailable.after).toContain("Scorer: Scorer unavailable (#2)");
  expect(unavailable.html).not.toContain(target.experimentId);
  expect(unavailable.html).not.toContain(nextQualificationId);
});

it("shows changes to unmatched-task behavior", async () => {
  const beforePolicy = policyJson();
  const afterPolicy = policyJson({
    onUnmatched: {
      kind: "fallback",
      configuration: backup,
      constraints: { ...constraints, maxMeanCostUsd: 1.5, maxLatencyMs: 3000 },
    },
  });
  const { html, before, after } = await renderRoutingDiff(beforePolicy, afterPolicy);
  expect(before).toContain("Unmatched tasks: Escalate");
  expect(after).toContain(
    `Unmatched tasks: Fallback · ${backup.modelKey} · codex · Node.js · Review agent · Definition revision unavailable · Benchmark unavailable · Qualification unavailable · quality ≥ 90%, trials ≥ 2, mean cost ≤ $1.5, p95 latency ≤ 3000 ms`,
  );
  expect(html).not.toContain("Routing policy changed.");
});

it("shows unmatched-task changes alongside task-class and rule changes", async () => {
  const beforePolicy = policyJson();
  const afterPolicy = policyJson({
    rule: { configuration: { ...target, workerRuntime: "workerd" } },
    taskClasses: [{ ...maintenance, name: "Bug triage" }],
    onUnmatched: { kind: "fallback", configuration: backup, constraints },
  });
  const { before, after } = await renderRoutingDiff(beforePolicy, afterPolicy);
  expect(before).toContain("Task class: Maintenance · maintenance");
  expect(before).toContain(`${target.modelKey} · codex · Node.js · Review agent`);
  expect(before).toContain("Unmatched tasks: Escalate");
  expect(after).toContain("Task class: Bug triage · maintenance");
  expect(after).toContain(`${target.modelKey} · codex · Cloudflare Workers · Review agent`);
  expect(after).toContain(`Unmatched tasks: Fallback · ${backup.modelKey} · codex · Node.js`);
});

it("keeps the generic routing summary when only entry ordering differs", async () => {
  const documentation = { id: id(10), slug: "docs", name: "Documentation" };
  const beforePolicy = policyJson({ taskClasses: [maintenance, documentation] });
  const afterPolicy = policyJson({ taskClasses: [documentation, maintenance] });
  const { before, after } = await renderRoutingDiff(beforePolicy, afterPolicy);
  expect(before).toContain("Routing policy changed.");
  expect(after).toContain("Routing policy changed.");
});
