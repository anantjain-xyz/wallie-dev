"use client";

import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import Link from "next/link";
import { useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { linearNeedsReconnect } from "@/features/onboarding/runtime-readiness";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { useReportStepDraft } from "@/features/onboarding/use-report-step-draft";
import { ConnectionEvidence, quietConnectionAction } from "@/features/settings/connection-evidence";
import { LinearReconnectNotice } from "@/features/settings/linear-reconnect-notice";
import type { FlashMessage } from "@/features/settings/settings-types";
import { dateFormatter, InlineActionMessage } from "@/features/settings/settings-ui";
import {
  LINEAR_KEY_ACCEPTED,
  useLinearKeyActions,
} from "@/features/settings/use-linear-key-actions";
import { workspaceConnectorsPath, workspaceIntegrationsPath } from "@/lib/routes";
import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";

import { linearStepActionState, type LinearKeyCheck } from "./action-states";
import type { OnboardingStepProps } from "./types";

/** Linear's personal API key page (Settings → Account → Security & access). */
const LINEAR_API_KEYS_URL = "https://linear.app/settings/account/security";

/**
 * The Linear step: save a workspace API key and test it. Issues route with the workspace's
 * default Linear routing; editing it stays in Integrations → Linear and Factory → Connectors.
 */
export default function LinearStep({
  data,
  onDraftStateChange,
  onRefresh,
  onStepActionStateChange,
}: OnboardingStepProps) {
  const [draft, setDraft] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [keyCheck, setKeyCheck] = useState<LinearKeyCheck | null>(null);
  const [savedPreview, setSavedPreview] = useState<WorkspaceSecretPreview | null>(null);
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const workspaceId = data.workspace.id;
  // A key saved here is newer than the page data until a refresh succeeds.
  const savedSecret =
    savedPreview &&
    (!data.linearSecret ||
      Date.parse(savedPreview.updatedAt) > Date.parse(data.linearSecret.updatedAt))
      ? savedPreview
      : data.linearSecret;
  const keyPresent = data.setupHealth.linearKey.configured || Boolean(savedSecret);

  const { saveKey, testKey } = useLinearKeyActions({
    onSaved: async (secret) => {
      // A key saved on this visit counts only once Linear accepts it.
      setKeyCheck("untested");
      setDraft("");
      setReplacing(false);
      setSavedPreview(secret);
      await onRefresh("linear:key");
    },
    onTested: setKeyCheck,
    setFeedback,
    workspaceId,
  });

  const busy = saveKey.isBusy || testKey.isBusy;
  useReportStepDraft(onDraftStateChange, { dirty: Boolean(draft.trim()), pending: busy });
  useReportStepActionState(onStepActionStateChange, linearStepActionState(data, keyCheck));

  const reconnectNotice = linearNeedsReconnect(data.setupHealth) ? (
    <LinearReconnectNotice connectorsHref={workspaceConnectorsPath(data.workspace.slug)} />
  ) : null;

  if (!data.canManage) {
    return (
      <div className="max-w-[76ch] space-y-4">
        {reconnectNotice}
        <p className="type-secondary text-muted">
          {keyPresent ? "A Linear API key is saved." : "No Linear API key is saved."}
        </p>
      </div>
    );
  }

  function save() {
    const value = draft.trim();
    if (!value) return;
    setFeedback(null);
    void saveKey.run(value);
  }

  const done = keyCheck === "passed" || (keyCheck === null && keyPresent);
  const showForm = !savedSecret || replacing;

  return (
    <div className="max-w-[76ch] space-y-4">
      {reconnectNotice}
      {savedSecret ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="type-secondary flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-muted">
            <ConnectionEvidence label="Key saved" state="saved" />
            {savedSecret.valuePreview ? (
              <span className="font-mono [overflow-wrap:anywhere]">{savedSecret.valuePreview}</span>
            ) : null}
            <time dateTime={savedSecret.updatedAt}>
              Updated {dateFormatter.format(new Date(savedSecret.updatedAt))}
            </time>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!showForm ? (
              <button
                className={quietConnectionAction}
                disabled={busy}
                onClick={() => {
                  setFeedback(null);
                  setReplacing(true);
                }}
                type="button"
              >
                Replace key
              </button>
            ) : null}
            <Button
              className="ui-button"
              disabled={busy}
              onClick={() => {
                setFeedback(null);
                void testKey.run(false);
              }}
              type="button"
            >
              <ActionButtonLabel idle="Test key" pending={testKey.isBusy} pendingLabel="Testing…" />
            </Button>
          </div>
        </div>
      ) : null}

      {showForm ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <label className="text-[13px] font-medium text-foreground" htmlFor="linear-api-key">
                {savedSecret ? "New Linear API key" : "Linear API key"}
              </label>
              <a
                className="type-secondary text-accent underline underline-offset-2 hover:text-foreground"
                href={LINEAR_API_KEYS_URL}
                rel="noreferrer"
                target="_blank"
              >
                Create a key in Linear
                <ArrowUpRightIcon className="-me-0.5 ms-0.5 inline-block size-3.5 align-[-0.2em]" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </div>
            <input
              autoComplete="off"
              className="ui-input font-mono"
              disabled={busy}
              id="linear-api-key"
              name="linearApiKey"
              onChange={(event) => {
                setFeedback(null);
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  save();
                }
              }}
              placeholder="lin_api_…"
              spellCheck={false}
              type="password"
              value={draft}
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {replacing ? (
              <Button
                className="ui-button"
                disabled={busy}
                onClick={() => {
                  setDraft("");
                  setReplacing(false);
                }}
                type="button"
              >
                Cancel
              </Button>
            ) : null}
            <Button
              className="ui-button-primary"
              disabled={busy || !draft.trim()}
              onClick={save}
              type="button"
            >
              <ActionButtonLabel
                idle="Save and test key"
                pending={busy}
                pendingLabel={testKey.isBusy ? "Testing…" : "Saving…"}
              />
            </Button>
          </div>
        </div>
      ) : null}

      {feedback?.kind === "success" && feedback.text === LINEAR_KEY_ACCEPTED ? (
        <div
          className="type-secondary flex flex-wrap items-center gap-2 rounded-content bg-success-soft p-2 text-success"
          role="status"
        >
          <ConnectionEvidence label="Test passed" state="checked" />
          <span>{LINEAR_KEY_ACCEPTED}</span>
        </div>
      ) : (
        <InlineActionMessage message={feedback} />
      )}

      {done && !showForm ? (
        <p className="type-secondary text-muted">
          Linear issues route with the default settings. Change them anytime in{" "}
          <Link
            className="text-accent underline underline-offset-2 hover:text-foreground"
            href={workspaceIntegrationsPath(data.workspace.slug, "linear")}
          >
            Integrations → Linear
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}
