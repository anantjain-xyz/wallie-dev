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
  REVIEW_READY_SETTLE_MAX_SECONDS,
  REVIEW_READY_SETTLE_MIN_SECONDS,
  reviewReadyHoldResponseSchema,
  reviewReadyHoldUpdateSchema,
  type ReviewReadyHoldSetting,
} from "@/lib/delivery-policy/review-ready-hold";

const MIN_MINUTES = REVIEW_READY_SETTLE_MIN_SECONDS / 60;
const MAX_MINUTES = REVIEW_READY_SETTLE_MAX_SECONDS / 60;

function readSetting(payload: unknown, pipelineId: string): ReviewReadyHoldSetting {
  const parsed = reviewReadyHoldResponseSchema.safeParse(payload);
  if (!parsed.success || parsed.data.setting.pipelineId !== pipelineId)
    throw new Error("The server returned an invalid review-ready setting. Reload to try again.");
  return parsed.data.setting;
}

/**
 * Per-pipeline opt-in that keeps a code session in progress until its PR's
 * checks settle. A live setting: it applies to new review gates immediately,
 * independent of the delivery policy revision or a factory draft.
 */
export function ReviewReadyHoldSection({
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
    <ReviewReadyHoldControls
      canManage={canManage}
      key={`${workspaceId}:${pipelineId}`}
      onDirtyChange={onDirtyChange}
      pipelineId={pipelineId}
      workspaceId={workspaceId}
    />
  );
}

function ReviewReadyHoldControls({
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
  const [setting, setSetting] = useState<ReviewReadyHoldSetting | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [autoRepairCi, setAutoRepairCi] = useState(false);
  const [autoRepairComments, setAutoRepairComments] = useState(false);
  const [minutes, setMinutes] = useState("30");
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [conflict, setConflict] = useState(false);

  function apply(saved: ReviewReadyHoldSetting) {
    setSetting(saved);
    setEnabled(saved.holdUntilReviewReady);
    setAutoRepairCi(saved.autoRepairCi);
    setAutoRepairComments(saved.autoRepairReviewComments);
    setMinutes(String(Math.round(saved.settleTimeoutSeconds / 60)));
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(
          `/api/workspaces/${workspaceId}/review-ready-hold?pipelineId=${encodeURIComponent(pipelineId)}`,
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
        setMessage({ kind: "error", text: "Couldn’t load the review-ready setting. Try again." });
      }
    }
    void load();
    return () => controller.abort();
  }, [loadRevision, pipelineId, workspaceId]);

  const dirty =
    canManage &&
    loadState === "ready" &&
    setting !== null &&
    (enabled !== setting.holdUntilReviewReady ||
      (enabled && autoRepairCi) !== setting.autoRepairCi ||
      (enabled && autoRepairComments) !== setting.autoRepairReviewComments ||
      minutes !== String(Math.round(setting.settleTimeoutSeconds / 60)));
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const save = useApiAction<
    { setting: ReviewReadyHoldSetting },
    [boolean, number, boolean, boolean]
  >({
    call: async (holdUntilReviewReady, settleTimeoutSeconds, repairCi, repairComments) => {
      const response = await fetch(`/api/workspaces/${workspaceId}/review-ready-hold`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pipelineId,
          expectedRevision: setting?.revision ?? 0,
          holdUntilReviewReady,
          settleTimeoutSeconds,
          autoRepairCi: repairCi,
          autoRepairReviewComments: repairComments,
        }),
      });
      if (response.status === 409) {
        setConflict(true);
        return Response.json({ code: "stale_review_ready_hold" }, { status: 409 });
      }
      return response;
    },
    errorText: "Couldn’t save the review-ready setting. Try again.",
    safeError: {
      messages: {
        stale_review_ready_hold:
          "The review-ready setting changed. Reload it before editing again.",
      },
      unconfirmed: "Couldn’t confirm the setting was saved. Reload it before trying again.",
    },
    onSuccess: (payload) => apply(readSetting(payload, pipelineId)),
    setFlashMessage: setMessage,
    successText: "Review-ready setting saved. It applies to the next review gate.",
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
    const parsed = reviewReadyHoldUpdateSchema.safeParse({
      pipelineId,
      expectedRevision: setting?.revision ?? 0,
      holdUntilReviewReady: enabled,
      settleTimeoutSeconds: minutes === "" ? null : Number(minutes) * 60,
      // Turning the hold off always turns automatic repair off with it.
      autoRepairCi: enabled && autoRepairCi,
      autoRepairReviewComments: enabled && autoRepairComments,
    });
    if (!parsed.success) {
      setMessage({
        kind: "error",
        text: `Enter a wait between ${MIN_MINUTES} and ${MAX_MINUTES} whole minutes.`,
      });
      return;
    }
    await save.run(
      parsed.data.holdUntilReviewReady,
      parsed.data.settleTimeoutSeconds,
      parsed.data.autoRepairCi ?? false,
      parsed.data.autoRepairReviewComments ?? false,
    );
  }

  return (
    <section aria-labelledby={`${descriptionId}-title`} className={settingsSubsectionClass}>
      <div className="max-w-2xl space-y-1">
        <h3 className={settingsSubheadingClass} id={`${descriptionId}-title`}>
          Wait for checks before review
        </h3>
        <p className="type-secondary text-muted" id={descriptionId}>
          Keep a code session in progress until its pull request’s checks finish, so reviewers
          aren’t asked to look at work that is still building. Sessions are released for review when
          every check passes, when only failures remain, or when the wait runs out. Requires a code
          delivery policy.
        </p>
      </div>
      {loadState === "loading" ? (
        <p aria-busy="true" className="text-sm text-muted" role="status">
          Loading review-ready setting…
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
            <legend className="sr-only">Wait for checks before review</legend>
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
              Hold review until the pull request is review-ready
            </label>
            <div className="space-y-1">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[13px] font-medium text-foreground has-[:disabled]:cursor-not-allowed has-[:disabled]:text-muted">
                <input
                  aria-describedby={`${descriptionId}-repair`}
                  checked={enabled && autoRepairCi}
                  className="h-4 w-4 shrink-0 accent-accent"
                  disabled={!enabled}
                  onChange={(event) => {
                    setAutoRepairCi(event.target.checked);
                    setMessage(null);
                  }}
                  type="checkbox"
                />
                Automatically fix failing CI before review
              </label>
              <p className="pl-7 text-xs text-muted" id={`${descriptionId}-repair`}>
                When every check has finished and at least one failed, Wallie reruns the stage once
                per commit with the failure details, counted against the session’s repair budget.
                Reviewers are still asked to review; nothing is merged or approved automatically.
                {!enabled ? " Turn on the hold to use this." : ""}
              </p>
            </div>
            <div className="space-y-1">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[13px] font-medium text-foreground has-[:disabled]:cursor-not-allowed has-[:disabled]:text-muted">
                <input
                  aria-describedby={`${descriptionId}-comments`}
                  checked={enabled && autoRepairComments}
                  className="h-4 w-4 shrink-0 accent-accent"
                  disabled={!enabled}
                  onChange={(event) => {
                    setAutoRepairComments(event.target.checked);
                    setMessage(null);
                  }}
                  type="checkbox"
                />
                Automatically address automated reviewer comments before review
              </label>
              <p className="pl-7 text-xs text-muted" id={`${descriptionId}-comments`}>
                Waits a few minutes after each push for review bots, then reruns the stage on
                unresolved threads a bot opened, once per commit and within the same repair budget.
                Wallie replies on each thread and resolves the ones it fixed. Threads people opened
                are left to reviewers.
                {!enabled ? " Turn on the hold to use this." : ""}
              </p>
            </div>
            <label className="block max-w-xs space-y-1.5 text-[13px] font-medium text-foreground">
              <span>Longest wait (minutes)</span>
              <input
                className="ui-input"
                max={MAX_MINUTES}
                min={MIN_MINUTES}
                onChange={(event) => {
                  setMinutes(event.target.value);
                  setMessage(null);
                }}
                required
                step={1}
                type="number"
                value={minutes}
              />
              <span className="block text-xs font-normal text-muted">
                {MIN_MINUTES} to {MAX_MINUTES} minutes, counted from when the pull request is
                updated.
              </span>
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
                  idle="Save review-ready setting"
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
