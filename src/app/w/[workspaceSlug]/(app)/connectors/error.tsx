"use client";

import { useParams, useSearchParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";
import { workspaceFactoryPath } from "@/lib/routes";

export default function ConnectorsError({ reset }: { reset: () => void }) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const factory = useSearchParams().get("factory") ?? undefined;
  return (
    <PageFailure
      reset={reset}
      returnHref={workspaceFactoryPath(workspaceSlug, { factory })}
      returnLabel="Back to factory overview"
    />
  );
}
