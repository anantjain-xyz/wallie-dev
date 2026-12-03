"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";

/** Re-reads the page's server data; shown only while something is still running. */
export function BenchmarkTrialRefresh({ className = "ui-button" }: { className?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <button
      aria-disabled={pending}
      className={`${className} aria-disabled:opacity-60`}
      onClick={() => {
        if (!pending) startTransition(() => router.refresh());
      }}
      type="button"
    >
      <ActionButtonLabel idle="Refresh" pending={pending} pendingLabel="Refreshing…" />
    </button>
  );
}
