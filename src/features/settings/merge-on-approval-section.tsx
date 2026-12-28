"use client";

import { useEffect, useId, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import type { FlashMessage } from "@/features/settings/settings-types";
import {
  InlineActionMessage,
  settingsSubheadingClass,
  settingsSubsectionClass,
} from "@/features/settings/settings-ui";
import { readResponseJson, useApiAction } from "@/features/settings/use-api-action";
import {
  mergeOnApprovalResponseSchema,
  type MergeOnApprovalSetting,
} from "@/lib/delivery-policy/merge-on-approval";

function readSetting(payload: unknown, pipelineId: string): MergeOnApprovalSetting {
  const parsed = mergeOnApprovalResponseSchema.safeParse(payload);
  if (!parsed.success || parsed.data.setting.pipelineId !== pipelineId)
    throw new Error("The server returned an invalid merge setting. Reload to try again.");
  return parsed.data.setting;
}

/**
 * Per-pipeline opt-out of merging the session's pull request when its last
 * stage is approved. On unless a manager turns it off. A live setting: it
 * applies to the next final approval, independent of a factory draft.
 */
export function MergeOnApprovalSection({
  canManage,
  onDirtyChange,
  pipelineId,
  workspaceId,
}: {
  canManage: boolean;
  /** Reports whether the form holds unsaved edits, so a page can guard leaving. */
  onDirtyChange?: (dirty: boolean) => void;
  pipelineId: string;
  workspaceId: string;
}) {
  return (
    <MergeOnApprovalControls
      canManage={canManage}
      key={`${workspaceId}:${pipelineId}`}
      onDirtyChange={onDirtyChange}
      pipelineId={pipelineId}
      workspaceId={workspaceId}
    />
  );
}

function MergeOnApprovalControls({
  canManage,
  onDirtyChange,
  pipelineId,
  workspaceId,
}: {
  canManage: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  pipelineId: string;
  workspaceId: string;
}) {
  const descriptionId = useId();
  const [loadRevision, setLoadRevision] = useState(0);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [setting, setSetting] = useState<MergeOnApprovalSetting | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [conflict, setConflict] = useState(false);

  function apply(saved: MergeOnApprovalSetting) {
    setSetting(saved);
    setEnabled(saved.mergeOnApproval);
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(
          `/api/workspaces/${workspaceId}/merge-on-approval?pipelineId=${encodeURIComponent(pipelineId)}`,
          { cache: "no-store", signal: controller.signal },
        );
        const saved = readSetting(await readResponseJson(response), pipelineId);
        if (controller.signal.aborted) return;
        apply(saved);
        setConflict(false);
        setLoadState("ready");
      } catch {
        if (controller.signal.aborted) return;
        setLoadState("error");
        setMessage({ kind: "error", text: "Couldn’t load the merge setting. Try again." });
      }
    }
    void load();
    return () => controller.abort();
  }, [loadRevision, pipelineId, workspaceId]);

  const dirty =
    canManage && loadState === "ready" && setting !== null && enabled !== setting.mergeOnApproval;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const save = useApiAction<{ setting: MergeOnApprovalSetting }, [boolean]>({
    call: async (mergeOnApproval) => {
      const response = await fetch(`/api/workspaces/${workspaceId}/merge-on-approval`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pipelineId,
          expectedRevision: setting?.revision ?? 0,
          mergeOnApproval,
        }),
      });
      if (response.status === 409) {
        setConflict(true);
        return Response.json({ code: "stale_merge_on_approval" }, { status: 409 });
      }
      return response;
    },
    errorText: "Couldn’t save the merge setting. Try again.",
    safeError: {
      messages: {
        stale_merge_on_approval: "The merge setting changed. Reload it before editing again.",
      },
      unconfirmed: "Couldn’t confirm the setting was saved. Reload it before trying again.",
    },
    onSuccess: (payload) => apply(readSetting(payload, pipelineId)),
    setFlashMessage: setMessage,
    successText: "Merge setting saved. It applies to the next final approval.",
  });

  function reload() {
    setLoadState("loading");
    setMessage(null);
    setLoadRevision((revision) => revision + 1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || conflict || save.isBusy || loadState !== "ready") return;
    setMessage(null);
    await save.run(enabled);
  }

  return (
    <section aria-labelledby={`${descriptionId}-title`} className={settingsSubsectionClass}>
      <div className="max-w-2xl space-y-1">
        <h3 className={settingsSubheadingClass} id={`${descriptionId}-title`}>
          Merge on approval
        </h3>
        <p className="type-secondary text-muted" id={descriptionId}>
          When a reviewer approves a code session’s last stage, Wallie squash-merges its pull
          request at exactly the commit that was reviewed. If branch protection or required checks
          block the merge, Wallie keeps retrying for 24 hours. A pull request that changed after
          approval is never merged. Sessions that include their factory’s landing stage land through
          that stage instead.
        </p>
      </div>
      {loadState === "loading" ? (
        <p aria-busy="true" className="text-sm text-muted" role="status">
          Loading merge setting…
        </p>
      ) : null}
      {loadState === "ready" ? (
        <form aria-describedby={descriptionId} className="space-y-4" onSubmit={submit}>
          {!canManage ? (
            <p className="text-[13px] text-muted">
              Only workspace owners and admins can change this setting.
            </p>
          ) : null}
          <fieldset className="space-y-4" disabled={!canManage || save.isBusy || conflict}>
            <legend className="sr-only">Merge on approval</legend>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[13px] font-medium text-foreground">
              <input
                checked={enabled}
                className="h-4 w-4 shrink-0 accent-accent"
                onChange={(event) => {
                  setEnabled(event.target.checked);
                  setMessage(null);
                }}
                type="checkbox"
              />
              Merge the pull request when the last stage is approved
            </label>
          </fieldset>
          <div className="flex flex-wrap gap-3">
            {canManage ? (
              <Button
                className="ui-button-primary"
                disabled={save.isBusy || conflict}
                type="submit"
              >
                <ActionButtonLabel
                  idle="Save merge setting"
                  pending={save.isBusy}
                  pendingLabel="Saving…"
                />
              </Button>
            ) : null}
            <Button className="ui-button" disabled={save.isBusy} onClick={reload} type="button">
              Reload saved setting
            </Button>
          </div>
        </form>
      ) : null}
      {loadState === "error" ? (
        <Button className="ui-button" onClick={reload} type="button">
          Retry loading setting
        </Button>
      ) : null}
      <InlineActionMessage message={message} />
    </section>
  );
}
