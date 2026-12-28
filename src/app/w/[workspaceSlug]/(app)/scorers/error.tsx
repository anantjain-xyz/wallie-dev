"use client";

import { FactoryPageFailure } from "@/components/app-shell/factory-page-failure";
import { workspaceScorersPath } from "@/lib/routes";

export default function ScorersError({ reset }: { reset: () => void }) {
  return (
    <FactoryPageFailure
      reset={reset}
      returnLabel="Back to scorers"
      returnPath={workspaceScorersPath}
    />
  );
}
