"use client";

import { useParams, useSearchParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";
import { workspaceScorersPath } from "@/lib/routes";

export default function ScorersError({ reset }: { reset: () => void }) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const factory = useSearchParams().get("factory") ?? undefined;
  return (
    <PageFailure
      reset={reset}
      returnHref={workspaceScorersPath(workspaceSlug, { factory })}
      returnLabel="Back to scorers"
    />
  );
}
