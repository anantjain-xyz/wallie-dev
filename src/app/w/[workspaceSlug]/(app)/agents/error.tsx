"use client";

import { useParams, useSearchParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";
import { workspaceAgentsPath } from "@/lib/routes";

export default function AgentsError({ reset }: { reset: () => void }) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const factory = useSearchParams().get("factory") ?? undefined;
  return (
    <PageFailure
      reset={reset}
      returnHref={workspaceAgentsPath(workspaceSlug, { factory })}
      returnLabel="Back to agents"
    />
  );
}
