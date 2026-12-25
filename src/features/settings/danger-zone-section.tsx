"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { workspaceAccessNotice } from "@/features/settings/workspace-action-error";
import { personalSettingsPath } from "@/lib/routes";

type DeleteWorkspaceResponse = {
  deleted: boolean;
  redirectTo?: string;
};

export function DangerZoneSection({
  canDelete,
  deletionRequested = false,
  workspaceId,
  workspaceName,
  workspaceSlug,
}: {
  canDelete: boolean;
  /** The page loaded while an accepted deletion was still being cleaned up. */
  deletionRequested?: boolean;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [acceptedConfirmation, setAcceptedConfirmation] = useState(
    deletionRequested ? workspaceName : null,
  );
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const confirmationInputRef = useRef<HTMLInputElement>(null);
  const deletionStarted = acceptedConfirmation !== null;

  async function deleteWorkspace(confirmation: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setDialogError(null);

    try {
      const response = await fetch(`/api/workspaces/${workspaceId}`, {
        body: JSON.stringify({ confirmation }),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      });
      if (!response.ok) {
        const notice = workspaceAccessNotice(response.status);
        if (notice || response.status === 400 || response.status === 403) {
          setDialogError(
            notice ??
              (response.status === 400
                ? "Type the workspace name exactly to confirm deletion."
                : "Only the workspace owner can perform this action."),
          );
          return;
        }
        throw new Error();
      }
      const payload = (await response.json()) as DeleteWorkspaceResponse;
      if (response.status === 202 && payload?.deleted === false) {
        setAcceptedConfirmation(confirmation);
        return;
      }
      if (response.status !== 200 || payload?.deleted !== true || !payload.redirectTo)
        throw new Error();

      // Full navigation: the current route belongs to a workspace that no longer
      // exists, so a hard load drops any stale client state cleanly.
      window.location.assign(payload.redirectTo);
    } catch {
      setDialogError(
        deletionStarted
          ? "Couldn’t confirm cleanup. Wallie will retry cleanup automatically."
          : "Couldn’t confirm deletion. Check your workspace list before trying again.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function handleOpenChange(open: boolean) {
    setDialogOpen(open);
    setDialogError(null);
    if (!open) setConfirmation("");
  }

  const confirmed = confirmation.trim() === workspaceName;

  return (
    <Section anchorId="danger-zone" title="Danger zone">
      <div className="ui-sheet border-danger/50 p-3 sm:p-4">
        {canDelete ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              {deletionStarted ? (
                <h3 className={settingsSubheadingClass}>Deletion in progress</h3>
              ) : null}
              <p className="type-secondary text-muted">
                {deletionStarted ? (
                  "Wallie will retry cleanup automatically."
                ) : (
                  <>
                    Permanently delete{" "}
                    <span className="font-medium text-foreground">{workspaceName}</span> and its
                    data.
                  </>
                )}
              </p>
            </div>
            <DestructiveConfirmationDialog
              actionDisabled={!deletionStarted && !confirmed}
              actionLabel={deletionStarted ? "Retry cleanup" : "Delete workspace"}
              cancelLabel={deletionStarted ? "Close" : "Keep workspace"}
              description={
                deletionStarted ? (
                  <>
                    <strong>{workspaceName}</strong> is being deleted. You can retry cleanup now or
                    let Wallie retry automatically.
                  </>
                ) : (
                  <>
                    This permanently removes <strong>{workspaceName}</strong>, its member access,
                    sessions, artifacts, integration settings, and secrets from Wallie. You can’t
                    undo this.
                  </>
                )
              }
              errorMessage={dialogError}
              initialFocusRef={deletionStarted ? undefined : confirmationInputRef}
              onConfirm={() => void deleteWorkspace(acceptedConfirmation ?? confirmation)}
              onOpenChange={handleOpenChange}
              open={dialogOpen}
              pending={busy}
              pendingLabel={deletionStarted ? "Retrying cleanup…" : "Deleting…"}
              title={deletionStarted ? "Deletion in progress" : `Delete ${workspaceName}?`}
              trigger={
                <Button
                  className={`${deletionStarted ? "ui-button" : "ui-button-danger"} min-h-11 shrink-0 self-start sm:min-h-9 sm:self-auto`}
                  type="button"
                >
                  {deletionStarted ? "View deletion progress" : "Delete workspace"}
                </Button>
              }
            >
              <div
                role="status"
                className={deletionStarted ? "type-body text-foreground" : "sr-only"}
              >
                {deletionStarted ? "Deletion started. Closing this dialog won’t stop it." : null}
              </div>
              {!deletionStarted && (
                <label className="block space-y-1.5">
                  <span className="text-[13px] font-medium text-foreground">
                    Type <span className="font-mono">{workspaceName}</span> to confirm
                  </span>
                  <input
                    ref={confirmationInputRef}
                    autoComplete="off"
                    className="ui-input"
                    disabled={busy}
                    name="confirmation"
                    onChange={(event) => setConfirmation(event.target.value)}
                    spellCheck={false}
                    value={confirmation}
                  />
                </label>
              )}
            </DestructiveConfirmationDialog>
          </div>
        ) : (
          <p className="type-secondary text-muted">
            Only the workspace owner can delete{" "}
            <span className="font-medium text-foreground">{workspaceName}</span>. To leave it, go to{" "}
            <Link
              className="text-accent underline underline-offset-2"
              href={personalSettingsPath(workspaceSlug, "leave-workspace")}
              prefetch={false}
            >
              Settings → Leave workspace
            </Link>
            .
          </p>
        )}
      </div>
    </Section>
  );
}
