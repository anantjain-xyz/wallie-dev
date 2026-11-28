"use client";

import { useRef, useState } from "react";

import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Section } from "@/features/settings/settings-ui";

type DeleteWorkspaceResponse = {
  deleted: boolean;
  redirectTo?: string;
};

type LeaveWorkspaceResponse = {
  redirectTo: string;
};

function accessNotice(status: number) {
  if (status === 401) return "Sign in to Wallie, then try this action again.";
  if (status === 404) return "This workspace isn’t available to your account.";
  return null;
}

export function DangerZoneSection({
  canDelete,
  workspaceId,
  workspaceName,
}: {
  canDelete: boolean;
  workspaceId: string;
  workspaceName: string;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [acceptedConfirmation, setAcceptedConfirmation] = useState<string | null>(null);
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
        const notice = accessNotice(response.status);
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

  async function leaveWorkspace() {
    if (busy) return;
    setBusy(true);
    setDialogError(null);

    try {
      const response = await fetch(`/api/workspaces/${workspaceId}/leave`, {
        method: "POST",
      });
      if (!response.ok) {
        const notice = accessNotice(response.status);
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
    if (!open) setConfirmation("");
  }

  const confirmed = confirmation.trim() === workspaceName;

  return (
    <Section anchorId="danger-zone" title="Danger zone">
      <div className="space-y-4 rounded-[6px] border border-danger/30 bg-danger-soft/40 p-5">
        {canDelete ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-foreground">
                {deletionStarted ? "Deletion in progress" : "Delete workspace"}
              </h3>
              <p className="mt-1 text-xs leading-5 text-muted">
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
                <button
                  className={`${deletionStarted ? "ui-button" : "ui-button-danger"} min-h-9 shrink-0`}
                  type="button"
                >
                  {deletionStarted ? "View deletion progress" : "Delete workspace"}
                </button>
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
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-foreground">Leave workspace</h3>
              <p className="mt-1 text-xs leading-5 text-muted">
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
                <button className="ui-button-danger min-h-9 shrink-0" type="button">
                  Leave workspace
                </button>
              }
            />
          </div>
        )}
      </div>
    </Section>
  );
}
