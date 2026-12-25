import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import { WorkflowEditor } from "@/features/factory-workflows/workflow-editor";
import { workflowGraphSchema } from "@/lib/factory-definitions/workflow-schema";
import type {
  WorkflowAuthoringSnapshot,
  WorkflowEditorCatalog,
} from "@/lib/factory-workflows/authoring-contracts";

const id = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const digest = "a".repeat(64);
const baseDefinition = { activationId: id(1), revisionId: id(2), digest };

const snapshot: WorkflowAuthoringSnapshot = {
  workflowId: id(3),
  displayName: "Release",
  baseDefinition,
  draftBaseDefinition: baseDefinition,
  activationId: null,
  draftId: id(4),
  draftDigest: digest,
  graph: workflowGraphSchema.parse({
    schemaVersion: 1,
    kind: "graph",
    entryNodeId: "build",
    nodes: [{ id: "build", kind: "agent", agentPromptRevisionId: id(7) }],
    edges: [],
    grants: [],
  }),
  recentDrafts: [{ id: id(4), revision: 1 }],
  publishedDraftId: null,
  publishedGraphRevisionId: null,
  selectedDraftId: null,
  selectedDraftGraph: null,
  selectedDraftDigest: null,
  selectedDraftBaseDefinition: null,
};

const choices: WorkflowEditorCatalog = {
  prompts: [{ id: id(7), label: "Build the change" }],
  approvers: [],
  profiles: [],
  writers: [],
  grant: null,
  nextCursors: { writers: null, prompts: null, approvers: null, profiles: null },
};

/** The whole editor. Edits stay in this tab, so reloading after one offers its recovery copy. */
export default function FactoryWorkflowEditorFixturePage() {
  if (isProductionDeploy()) notFound();

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8">
      <WorkflowEditor
        initial={snapshot}
        choices={choices}
        workspaceSlug="acme"
        factoryId={id(6)}
        canOpenPipeline
        endpoint="/api/dev-fixture/factory-workflow"
        recoveryOwner={id(8)}
      />
    </main>
  );
}
