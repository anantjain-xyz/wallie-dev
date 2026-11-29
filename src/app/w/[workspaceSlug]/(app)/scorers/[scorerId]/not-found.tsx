"use client";

import { useParams } from "next/navigation";

import { PageFailure } from "@/components/ui/page-failure";
import { workspaceScorersPath } from "@/lib/routes";

export default function ScorerNotFound() {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  return (
    <PageFailure
      notFound
      returnHref={workspaceScorersPath(workspaceSlug)}
      returnLabel="Back to scorers"
    />
  );
}
