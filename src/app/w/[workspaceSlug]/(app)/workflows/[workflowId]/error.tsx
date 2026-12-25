"use client";

import { useParams, useSearchParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";
import { workspaceWorkflowsPath } from "@/lib/routes";

export default function WorkflowEditorError({ reset }: { reset: () => void }) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const factory = useSearchParams().get("factory") ?? undefined;
  return (
    <PageFailure
      reset={reset}
      returnHref={workspaceWorkflowsPath(workspaceSlug, { factory })}
      returnLabel="Back to workflows"
    />
  );
}
