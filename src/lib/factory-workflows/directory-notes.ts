import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { productDeliveryGraphBlockers } from "@/features/factory-workflows/product-delivery-draft";
import type { Database } from "@/lib/supabase/database.types";

import { readWorkflowAuthoring } from "./authoring";
import type { WorkflowBaseDefinition } from "./authoring-contracts";
import { loadWorkflowEditorChoices } from "./reference-catalog";
import type { WorkflowTemplateRevision } from "./workflow-templates";

type DirectoryWorkflow = {
  workflowId: string;
  template: WorkflowTemplateRevision | null;
  draftRevision: number | null;
  publication: unknown;
};

export async function loadWorkflowDirectoryCardNotes(
  scope: { supabase: SupabaseClient<Database>; workspaceId: string; factoryId: string },
  base: WorkflowBaseDefinition | null,
  workflows: readonly DirectoryWorkflow[],
) {
  const notes = new Map<string, { runtimeMessages: string[]; graphMessages: string[] }>();
  const pending = workflows.filter(
    (workflow) => !workflow.publication && workflow.template?.id === "product-delivery",
  );
  if (!pending.length) return notes;

  const drafted = pending.filter((workflow) => workflow.draftRevision !== null);
  const snapshots = await Promise.all(
    drafted.map((workflow) =>
      readWorkflowAuthoring(scope.supabase, {
        workspaceId: scope.workspaceId,
        factoryId: scope.factoryId,
        workflowId: workflow.workflowId,
      }).catch(() => null),
    ),
  );
  const graphs = snapshots.flatMap((snapshot) => (snapshot?.graph ? [snapshot.graph] : []));
  const choices = await loadWorkflowEditorChoices(
    scope,
    base,
    { id: "product-delivery", version: 1 },
    null,
    graphs,
  ).catch(() => null);
  const runtimeMessages = (choices?.productDeliveryPublishBlockers ?? []).map(
    ({ message }) => message,
  );
  const graphByWorkflow = new Map(
    drafted.map((workflow, index) => [workflow.workflowId, snapshots[index]?.graph ?? null]),
  );

  for (const workflow of pending) {
    const graph = graphByWorkflow.get(workflow.workflowId);
    notes.set(workflow.workflowId, {
      runtimeMessages,
      graphMessages:
        workflow.draftRevision === null
          ? []
          : graph && choices
            ? productDeliveryGraphBlockers(graph, choices).map(({ message }) => message)
            : ["Open the draft to review what is blocking publish."],
    });
  }
  return notes;
}
