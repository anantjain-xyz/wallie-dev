"use client";

import { useState } from "react";

import { NodeFields } from "@/features/factory-workflows/editor-fields";
import type { WorkflowGraphDraft } from "@/features/factory-workflows/editor-graph";
import { emptyTemplateRoles } from "@/features/factory-workflows/editor-recovery";
import { TemplateSetup } from "@/features/factory-workflows/template-setup";
import type { WorkflowEditorCatalog } from "@/lib/factory-workflows/authoring-contracts";

const id = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, "0")}`;

const choices: WorkflowEditorCatalog = {
  prompts: [
    { id: id(101), label: "Implementation · Revision 1" },
    { id: id(102), label: "Reviewer · Revision 2" },
  ],
  approvers: [],
  profiles: [
    {
      id: id(1),
      digest: "a".repeat(64),
      label: "Implementation · Codex gpt-6.3-astra · acme/app · Activation 1 · 2026-12-01",
      templateRole: { promptRevisionId: id(101), canRunForeman: true },
    },
  ],
  writers: [],
  grant: { id: id(3), version: 1 },
  templateSource: {
    label: "Specification",
    anyoneCanApprove: true,
    approverMemberIds: [],
    hasRequiredEvidence: true,
    canDraftProductScope: true,
  },
  nextCursors: { approvers: null, prompts: null, profiles: null, writers: null },
};

/** Set up a scoped fix, then edit the review step that "Use template in draft" creates. */
export function ReviewRulesFixture() {
  const [roles, setRoles] = useState(emptyTemplateRoles);
  const [graph, setGraph] = useState<WorkflowGraphDraft>({
    schemaVersion: 1,
    kind: "graph",
    entryNodeId: "work.review",
    nodes: [
      {
        id: "work.review",
        kind: "review",
        reviewerPromptRevisionId: id(102),
        ruleIds: ["scope", "validation"],
      },
    ],
    edges: [],
    grants: [],
  });
  const review = graph.nodes.findIndex(({ kind }) => kind === "review");
  return (
    <>
      <section className="grid gap-4">
        <h2 className="type-label">Scoped fix template roles</h2>
        <TemplateSetup
          template={{ id: "scoped-fix", version: 1 }}
          choices={choices}
          disabled={false}
          roles={roles}
          setRoles={setRoles}
          loadMore={() => undefined}
          apply={setGraph}
        />
      </section>
      <section className="ui-sheet grid gap-4 p-4 sm:p-5">
        <h2 className="type-label">Review step rules</h2>
        <NodeFields
          graph={graph}
          edit={setGraph}
          diagnostics={[]}
          choices={choices}
          index={review}
        />
      </section>
    </>
  );
}
