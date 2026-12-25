"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { runWorkspaceGuardedNavigation } from "@/components/app-shell/workspace-navigation-guard";
import { FilterSelect } from "@/components/insights/filter-select";

/**
 * The suite revision picker in the suite page's filter row. Each option's
 * href is built on the server, so the client only navigates.
 */
export function BenchmarkSuiteRevisionSelect({
  options,
  value,
}: {
  options: readonly { href: string; label: string; value: string }[];
  value: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <FilterSelect
      className="max-w-full"
      disabled={pending}
      label="Suite revision"
      onValueChange={(next) => {
        const option = options.find((choice) => choice.value === next);
        if (!option || next === value) return;
        // Another revision closes the suite and task editors, so their unsaved edits ask first.
        runWorkspaceGuardedNavigation(() =>
          startTransition(() => router.push(option.href, { scroll: false })),
        );
      }}
      options={options.map(({ label, value: optionValue }) => ({ label, value: optionValue }))}
      value={value}
    />
  );
}
