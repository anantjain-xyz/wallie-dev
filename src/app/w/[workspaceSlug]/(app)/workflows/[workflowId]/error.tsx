"use client";

import { FactoryPageFailure } from "@/components/app-shell/factory-page-failure";
import { workspaceWorkflowsPath } from "@/lib/routes";

export default function WorkflowEditorError({ reset }: { reset: () => void }) {
  return (
    <FactoryPageFailure
      reset={reset}
      returnLabel="Back to workflows"
      returnPath={workspaceWorkflowsPath}
    />
  );
}
