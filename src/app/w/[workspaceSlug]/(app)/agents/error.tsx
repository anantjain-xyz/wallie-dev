"use client";

import { FactoryPageFailure } from "@/components/app-shell/factory-page-failure";
import { workspaceAgentsPath } from "@/lib/routes";

export default function AgentsError({ reset }: { reset: () => void }) {
  return (
    <FactoryPageFailure
      reset={reset}
      returnLabel="Back to agents"
      returnPath={workspaceAgentsPath}
    />
  );
}
