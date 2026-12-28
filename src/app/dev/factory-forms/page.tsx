import { notFound } from "next/navigation";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { isProductionDeploy } from "@/env/deploy";
import { AgentPromptForm } from "@/features/factory-agents/agent-prompt-form";
import { TaskCurationEditor } from "@/features/factory-benchmarks/task-curation-editor";
import { ApproveGrant } from "@/features/factory-governance/governance-actions";
import { FactoryLinearStageRouting } from "@/features/settings/factory-linear-stage-routing";

import { SkillSelectionFixture } from "./skill-selection-fixture";

const id = (suffix: number) => `60900000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const factoryId = id(1);
const workspaceId = id(2);
const scope = { factoryId, workspaceId, workspaceSlug: "example" };

/** The forms call their real API routes; answer those in the browser to reach a given state. */
export default function FactoryFormsFixturePage() {
  if (isProductionDeploy()) notFound();

  return (
    <OverlayProvider>
      <main className="mx-auto grid w-full max-w-3xl gap-10 px-4 py-8">
        <header className="grid gap-1">
          <h1 className="type-page-title">Factory form fixtures</h1>
          <p className="text-sm text-muted">
            Linear stage routing, execution grant approval, a definition&apos;s skills, a new agent
            and a benchmark task.
          </p>
        </header>
        <section className="ui-sheet min-w-0 p-5" data-fixture="stage-routing">
          <FactoryLinearStageRouting
            factoryId={factoryId}
            factoryName="Release factory"
            workspaceId={workspaceId}
          />
        </section>
        <section className="ui-sheet min-w-0 p-5" data-fixture="approve-grant">
          <ApproveGrant
            isOperator
            members={[{ id: id(3), label: "Jamie Sample" }]}
            policies={[
              {
                id: id(4),
                label: "Revision 3 (current workspace policy)",
                requirements: {
                  maxCostUsd: 5,
                  maxExecutionMs: 900_000,
                  maxRepairAttempts: 2,
                  maxTotalTokens: 200_000,
                  version: 1,
                },
              },
            ]}
            principals={[{ id: id(5), label: "Release runner" }]}
            repositories={[{ id: id(7), label: "example/releases" }]}
            scope={scope}
            selectedPrincipal={id(5)}
            tools={[]}
          />
        </section>
        <section className="ui-sheet min-w-0 p-5" data-fixture="skill-selection">
          <SkillSelectionFixture />
        </section>
        <section className="min-w-0" data-fixture="new-agent">
          <AgentPromptForm {...scope} form={{ kind: "create" }} />
        </section>
        <section className="min-w-0" data-fixture="benchmark-task">
          <TaskCurationEditor
            {...scope}
            revision={{
              acceptance_criteria: "The invoice total matches the sum of its lines.",
              eligibility_reason: null,
              id: id(8),
              name: "Invoice import",
              replay_eligibility: "eligible",
              revision_number: 2,
              tags: ["ui"],
              task_id: id(9),
            }}
          />
        </section>
      </main>
    </OverlayProvider>
  );
}
