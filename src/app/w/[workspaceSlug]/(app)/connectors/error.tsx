"use client";

import { useParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";
import { workspaceFactoryPath } from "@/lib/routes";

export default function ConnectorsError({ reset }: { reset: () => void }) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  return (
    <PageFailure
      reset={reset}
      returnHref={workspaceFactoryPath(workspaceSlug)}
      returnLabel="Back to factory overview"
    />
  );
}
