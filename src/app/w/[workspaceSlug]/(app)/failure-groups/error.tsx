"use client";

import { FactoryPageFailure } from "@/components/app-shell/factory-page-failure";
import { workspaceFailureGroupsPath } from "@/lib/routes";

export default function FailureGroupsError({ reset }: { reset: () => void }) {
  return (
    <FactoryPageFailure
      reset={reset}
      returnLabel="Back to failure groups"
      returnPath={workspaceFailureGroupsPath}
    />
  );
}
