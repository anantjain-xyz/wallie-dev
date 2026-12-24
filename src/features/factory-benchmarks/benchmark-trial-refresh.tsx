"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";

/** Re-reads the page’s server data. */
export function BenchmarkTrialRefresh({ className = "ui-button" }: { className?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <Button
      aria-disabled={pending}
      className={`${className} aria-disabled:cursor-not-allowed aria-disabled:text-muted`}
      onClick={() => {
        if (!pending) startTransition(() => router.refresh());
      }}
      type="button"
    >
      <ActionButtonLabel idle="Refresh" pending={pending} pendingLabel="Refreshing…" />
    </Button>
  );
}
