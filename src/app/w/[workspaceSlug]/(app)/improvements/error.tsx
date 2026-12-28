"use client";

import { FactoryPageFailure } from "@/components/app-shell/factory-page-failure";
import { workspaceImprovementsPath } from "@/lib/routes";

export default function ImprovementsError({ reset }: { reset: () => void }) {
  return (
    <FactoryPageFailure
      reset={reset}
      returnLabel="Back to improvements"
      returnPath={workspaceImprovementsPath}
    />
  );
}
