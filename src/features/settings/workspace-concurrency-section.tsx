"use client";

import { useEffect, useId, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, Section } from "@/features/settings/settings-ui";
import { readResponseJson, useApiAction } from "@/features/settings/use-api-action";
import { AGENT_CONFIG_LIMITS } from "@/lib/agent-config/contracts";
import {
  workspaceConcurrencyResponseSchema,
  workspaceConcurrencyUpdateSchema,
  type WorkspaceConcurrencySetting,
} from "@/lib/agent-config/workspace-concurrency";

const { min: MIN_LIMIT, max: MAX_LIMIT } = AGENT_CONFIG_LIMITS.concurrency_limit;

function readSetting(payload: unknown): WorkspaceConcurrencySetting {
  const parsed = workspaceConcurrencyResponseSchema.safeParse(payload);
  if (!parsed.success)
    throw new Error("The server returned an invalid concurrency limit. Reload to try again.");
  return parsed.data;
}

function summary(setting: WorkspaceConcurrencySetting | null) {
  if (!setting) return undefined;
  const limit = setting.concurrencyLimit ?? setting.defaultConcurrencyLimit;
  const jobs = `${limit} job${limit === 1 ? "" : "s"} at once`;
  return setting.concurrencyLimit === null ? `${jobs} (default)` : jobs;
}

/**
 * Workspace-wide agent concurrency limit. Every running job in the workspace,
 * whatever its factory, counts against this one value, and a save applies to
 * the next job claim (no factory draft or publish).
 */
export function WorkspaceConcurrencySection({
  anchorId = "run-concurrency",
  canManage,
  workspaceId,
}: {
  anchorId?: string;
  canManage: boolean;
  workspaceId: string;
}) {
  const descriptionId = useId();
  const [loadRevision, setLoadRevision] = useState(0);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [setting, setSetting] = useState<WorkspaceConcurrencySetting | null>(null);
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState<FlashMessage | null>(null);

  function apply(saved: WorkspaceConcurrencySetting) {
    setSetting(saved);
    setDraft(saved.concurrencyLimit === null ? "" : String(saved.concurrencyLimit));
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/workspaces/${workspaceId}/concurrency-limit`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const saved = readSetting(await readResponseJson(response));
        if (controller.signal.aborted) return;
        apply(saved);
        setLoadState("ready");
      } catch {
        if (controller.signal.aborted) return;
        setLoadState("error");
        setMessage({ kind: "error", text: "Couldn’t load the concurrency limit. Try again." });
      }
    }
    void load();
    return () => controller.abort();
  }, [loadRevision, workspaceId]);

  const save = useApiAction<WorkspaceConcurrencySetting, [number | null]>({
    call: (concurrencyLimit) =>
      fetch(`/api/workspaces/${workspaceId}/concurrency-limit`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ concurrencyLimit }),
      }),
    errorText: "Couldn’t save the concurrency limit. Try again.",
    safeError: {
      unconfirmed: "Couldn’t confirm the limit was saved. Reload it before trying again.",
    },
    onSuccess: (payload) => apply(readSetting(payload)),
    setFlashMessage: setMessage,
    successText: "Concurrency limit saved. It applies to the next job in every factory.",
  });

  const saved = setting?.concurrencyLimit === null ? "" : String(setting?.concurrencyLimit ?? "");
  const dirty = loadState === "ready" && draft.trim() !== saved;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || save.isBusy || loadState !== "ready" || !dirty) return;
    setMessage(null);
    const trimmed = draft.trim();
    const parsed = workspaceConcurrencyUpdateSchema.safeParse({
      concurrencyLimit: trimmed === "" ? null : Number(trimmed),
    });
    if (!parsed.success) {
      setMessage({
        kind: "error",
        text: `Enter a whole number from ${MIN_LIMIT} to ${MAX_LIMIT}, or leave it empty for the default.`,
      });
      return;
    }
    await save.run(parsed.data.concurrencyLimit);
  }

  function reload() {
    setLoadState("loading");
    setMessage(null);
    setLoadRevision((revision) => revision + 1);
  }

  return (
    <Section
      anchorId={anchorId}
      disclosure={{
        attention: dirty ? "Unsaved changes" : undefined,
        open: dirty,
        summary: summary(setting),
      }}
      tagline="How many agent jobs can run at the same time across the whole workspace. It applies to every factory and takes effect for the next job; there is nothing to publish."
      title="Run concurrency"
    >
      <div className="space-y-4">
        {loadState === "loading" ? (
          <p aria-busy="true" className="text-sm text-muted" role="status">
            Loading concurrency limit…
          </p>
        ) : null}
        {loadState === "ready" ? (
          <form
            aria-describedby={descriptionId}
            className="ui-sheet space-y-4 p-4"
            onSubmit={submit}
          >
            {!canManage ? (
              <p className="text-[13px] text-muted">
                Only workspace owners and admins can change this setting.
              </p>
            ) : null}
            <label className="block max-w-xs space-y-1.5 text-[13px] font-medium text-foreground">
              <span>Concurrent agent jobs</span>
              <input
                aria-describedby={descriptionId}
                className="ui-input"
                disabled={!canManage || save.isBusy}
                inputMode="numeric"
                max={MAX_LIMIT}
                min={MIN_LIMIT}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setMessage(null);
                }}
                placeholder={String(setting?.defaultConcurrencyLimit ?? "")}
                step={1}
                type="number"
                value={draft}
              />
              <span className="block text-xs font-normal text-muted" id={descriptionId}>
                {MIN_LIMIT} to {MAX_LIMIT}. Jobs from all factories share this limit; extra jobs
                wait in the queue. Leave it empty to use the default of{" "}
                {setting?.defaultConcurrencyLimit}.
              </span>
            </label>
            <div className="flex flex-wrap gap-3">
              {canManage ? (
                <Button
                  className="ui-button-primary"
                  disabled={save.isBusy || !dirty}
                  type="submit"
                >
                  <ActionButtonLabel
                    idle="Save concurrency limit"
                    pending={save.isBusy}
                    pendingLabel="Saving…"
                  />
                </Button>
              ) : null}
              {dirty ? (
                <Button
                  className="ui-button"
                  disabled={save.isBusy}
                  onClick={() => {
                    setDraft(saved);
                    setMessage(null);
                  }}
                  type="button"
                >
                  Discard changes
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}
        {loadState === "error" ? (
          <Button className="ui-button" onClick={reload} type="button">
            Retry loading
          </Button>
        ) : null}
        <InlineActionMessage message={message} />
      </div>
    </Section>
  );
}
