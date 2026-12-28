"use client";

import { useParams, useSearchParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";
import { workspaceBenchmarksPath } from "@/lib/routes";

export default function BenchmarkTrialNotFound() {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const factory = useSearchParams().get("factory") ?? undefined;
  return (
    <PageFailure
      notFound
      returnHref={workspaceBenchmarksPath(workspaceSlug, { factory })}
      returnLabel="Back to Benchmarks"
      title="Trial unavailable"
    />
  );
}
