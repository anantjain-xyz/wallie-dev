"use client";

import { FactoryPageFailure } from "@/components/app-shell/factory-page-failure";
import { workspaceBenchmarksPath } from "@/lib/routes";

export default function BenchmarkError({ reset }: { reset: () => void }) {
  return (
    <FactoryPageFailure
      reset={reset}
      returnLabel="Back to benchmarks"
      returnPath={workspaceBenchmarksPath}
    />
  );
}
