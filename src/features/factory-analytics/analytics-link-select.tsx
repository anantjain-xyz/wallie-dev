"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { FilterSelect } from "@/components/insights/filter-select";

/** A filter dropdown whose options are links: choosing one navigates without a submit button. */
export function AnalyticsLinkSelect({
  label,
  options,
  value,
}: {
  label: string;
  options: readonly { label: string; value: string; href: string }[];
  value: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <FilterSelect
      align="end"
      disabled={pending}
      label={label}
      onValueChange={(next) => {
        const target = options.find((option) => option.value === next);
        if (target && next !== value)
          startTransition(() => router.push(target.href, { scroll: false }));
      }}
      options={options.map(({ label: text, value: option }) => ({ label: text, value: option }))}
      value={value}
    />
  );
}
