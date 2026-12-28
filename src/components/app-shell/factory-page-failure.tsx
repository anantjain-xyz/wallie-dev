"use client";

import { useParams, useSearchParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";

/** An `error.tsx` body for a page under a factory: it leads back to a page in the same factory. */
export function FactoryPageFailure({
  reset,
  returnLabel,
  returnPath,
}: {
  reset: () => void;
  returnLabel: string;
  returnPath: (workspaceSlug: string, query: { factory?: string }) => string;
}) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const factory = useSearchParams().get("factory") ?? undefined;
  return (
    <PageFailure
      reset={reset}
      returnHref={returnPath(workspaceSlug, { factory })}
      returnLabel={returnLabel}
    />
  );
}
