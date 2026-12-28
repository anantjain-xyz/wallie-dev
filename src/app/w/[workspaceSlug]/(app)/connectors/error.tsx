"use client";

import { FactoryPageFailure } from "@/components/app-shell/factory-page-failure";
import { workspaceFactoryPath } from "@/lib/routes";

export default function ConnectorsError({ reset }: { reset: () => void }) {
  return (
    <FactoryPageFailure
      reset={reset}
      returnLabel="Back to factory overview"
      returnPath={workspaceFactoryPath}
    />
  );
}
