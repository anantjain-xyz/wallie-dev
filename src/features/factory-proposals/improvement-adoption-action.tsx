"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { notifySessionRepositoriesChanged } from "@/features/sessions/session-repository-cache-events";
import type { FactoryImprovementAdoptionCommand } from "@/lib/factory-proposals/adoption-contracts";

export function ImprovementAdoptionAction({
  endpoint,
  command,
  workspaceId,
}: {
  endpoint: string;
  command: FactoryImprovementAdoptionCommand;
  workspaceId: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function adopt() {
    setPending(true);
    setError(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!response.ok) {
        const result: unknown = await response.json().catch(() => null);
        const message = result && typeof result === "object" && "error" in result && result.error;
        throw new Error(typeof message === "string" ? message : "The adoption request failed.");
      }
      setComplete(true);
      // New session keeps the factory's options for a while; they now have a new definition.
      notifySessionRepositoriesChanged(workspaceId);
      setOpen(false);
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The adoption request failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <DestructiveConfirmationDialog
      actionLabel="Verify and adopt"
      actionTone="primary"
      description="Wallie checks that a person approved the pull request and it was merged on GitHub. This changes the configuration for new sessions."
      errorMessage={error}
      onConfirm={() => void adopt()}
      onOpenChange={(value) => {
        setError(null);
        setOpen(value);
      }}
      open={open}
      pending={pending}
      pendingLabel="Verifying reviewed merge…"
      title="Adopt this configuration?"
      trigger={
        <Button className="ui-button ui-button-primary" disabled={complete} type="button">
          {complete ? "Configuration adopted" : "Adopt configuration"}
        </Button>
      }
    />
  );
}
