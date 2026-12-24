"use client";

import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Section } from "@/features/settings/settings-ui";
import { workspaceAccessNotice } from "@/features/settings/workspace-action-error";
import { workspaceDangerZonePath } from "@/lib/routes";

type LeaveWorkspaceResponse = {
  redirectTo: string;
};

/**
 * Settings → Leave workspace: the signed-in member removes themselves from the workspace. The
 * owner cannot leave (the API refuses it too); they can delete the workspace from Workspace →
 * General instead.
 */
export function LeaveWorkspaceSection({
  isOwner,
  workspaceId,
  workspaceName,
  workspaceSlug,
}: {
  isOwner: boolean;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function leaveWorkspace() {
    if (busy) return;
    setBusy(true);
    setDialogError(null);

    try {
      const response = await fetch(`/api/workspaces/${workspaceId}/leave`, {
        method: "POST",
      });
      if (!response.ok) {
        const notice = workspaceAccessNotice(response.status);
        if (notice || response.status === 403) {
          setDialogError(notice ?? "The workspace owner can’t leave the workspace.");
          setBusy(false);
          return;
        }
        throw new Error();
      }
      const payload = (await response.json()) as LeaveWorkspaceResponse;
      if (!payload?.redirectTo) throw new Error();
      window.location.assign(payload.redirectTo);
    } catch {
      setDialogError(
        "Couldn’t confirm whether you left. Check your workspace list before trying again.",
      );
      setBusy(false);
    }
  }

  function handleOpenChange(open: boolean) {
    setDialogOpen(open);
    setDialogError(null);
  }

  return (
    <Section anchorId="leave-workspace" title="Leave workspace">
      <div className="ui-sheet border-danger/50 p-3 sm:p-4">
        {isOwner ? (
          <p className="type-secondary text-muted">
            You own <span className="font-medium text-foreground">{workspaceName}</span>, so you
            can’t leave it. To remove it, delete it in{" "}
            <Link
              className="text-accent underline underline-offset-2"
              href={workspaceDangerZonePath(workspaceSlug)}
              prefetch={false}
            >
              Workspace → General
            </Link>
            .
          </p>
        ) : (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="type-secondary text-muted">
                Remove yourself from{" "}
                <span className="font-medium text-foreground">{workspaceName}</span>. You lose
                access immediately.
              </p>
            </div>
            <DestructiveConfirmationDialog
              actionLabel="Leave workspace"
              cancelLabel="Stay in workspace"
              description={
                <>
                  You’ll lose access to <strong>{workspaceName}</strong> immediately. A workspace
                  owner or admin can invite you again.
                </>
              }
              errorMessage={dialogError}
              onConfirm={() => void leaveWorkspace()}
              onOpenChange={handleOpenChange}
              open={dialogOpen}
              pending={busy}
              pendingLabel="Leaving…"
              title={`Leave ${workspaceName}?`}
              trigger={
                <Button
                  className="ui-button-danger min-h-11 shrink-0 self-start sm:min-h-9 sm:self-auto"
                  type="button"
                >
                  Leave workspace
                </Button>
              }
            />
          </div>
        )}
      </div>
    </Section>
  );
}
