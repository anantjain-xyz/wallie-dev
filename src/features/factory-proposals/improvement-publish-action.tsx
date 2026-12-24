"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";

import {
  ImprovementRequestStalled,
  postImprovementCommand,
  routeError,
} from "./improvement-request";

/**
 * Opens (or, when a previous attempt is still pending, resumes) the GitHub pull
 * request for a qualified revision. The route takes no body and is idempotent
 * per revision, so a retry reuses the same branch and pull request.
 */
export function ImprovementPublishAction({
  endpoint,
  retry = false,
}: {
  endpoint: string;
  retry?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function publish() {
    setPending(true);
    setError(null);
    try {
      const response = await postImprovementCommand(endpoint, {});
      if (!response.ok) {
        throw new Error(routeError(response.body) ?? "Could not open the pull request. Try again.");
      }
      setNotice(
        response.status === 202
          ? "Wallie hasn’t confirmed the pull request yet. Retry in a moment. If it stays pending, check the definition repository on GitHub."
          : "Pull request opened.",
      );
      setOpen(false);
      router.refresh();
    } catch (failure) {
      setError(
        failure instanceof ImprovementRequestStalled
          ? "No response yet. Wallie may still be opening the pull request. Retry to resume the same revision, or reload to check."
          : failure instanceof Error
            ? failure.message
            : "Could not open the pull request. Try again.",
      );
    } finally {
      setPending(false);
    }
  }

  const label = retry ? "Retry pull request" : "Open pull request";
  return (
    <div className="flex flex-col items-start gap-1.5">
      <DestructiveConfirmationDialog
        actionLabel={label}
        actionTone="primary"
        description="Wallie pushes this candidate to a branch in the factory’s definition repository and opens a pull request. A person must approve and merge it on GitHub before it can be adopted."
        errorMessage={error}
        onConfirm={() => void publish()}
        onOpenChange={(value) => {
          setError(null);
          setOpen(value);
        }}
        open={open}
        pending={pending}
        pendingLabel="Opening pull request…"
        title="Open a pull request for this revision?"
        trigger={
          <Button className="ui-button ui-button-primary" type="button">
            {label}
          </Button>
        }
      />
      {notice ? (
        <p className="type-annotation text-muted" role="status">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
