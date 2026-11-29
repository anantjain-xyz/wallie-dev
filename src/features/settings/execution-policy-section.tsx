"use client";

import { useEffect, useId, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import {
  FactorySettingsForm,
  type FactorySettingsFormRevision,
} from "@/features/settings/factory-settings";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useBlockPersonalSettings } from "@/features/settings/personal-settings-navigation";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { readResponseJson, useApiAction } from "@/features/settings/use-api-action";
import {
  executionPolicyResponseSchema,
  executionRequirementsSchema,
  type ExecutionPolicy,
  type ExecutionRequirements,
} from "@/lib/execution-policy/contracts";

type PolicyDraft = {
  version: 1;
  maxRepairAttempts: string;
  maxExecutionMinutes: string;
  maxTotalTokens: string;
  maxCostUsd: string;
};

const newRequirements: ExecutionRequirements = {
  version: 1,
  maxRepairAttempts: 3,
  maxExecutionMs: 3_600_000,
  maxTotalTokens: null,
  maxCostUsd: null,
};

function toDraft(requirements: ExecutionRequirements): PolicyDraft {
  return {
    version: requirements.version,
    maxRepairAttempts: String(requirements.maxRepairAttempts),
    maxExecutionMinutes: String(requirements.maxExecutionMs / 60_000),
    maxTotalTokens: requirements.maxTotalTokens === null ? "" : String(requirements.maxTotalTokens),
    maxCostUsd: requirements.maxCostUsd === null ? "" : String(requirements.maxCostUsd),
  };
}

function readPolicy(payload: unknown, workspaceId: string) {
  const parsed = executionPolicyResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("The server returned an invalid execution policy. Reload to try again.");
  }
  const policy = parsed.data.policy;
  if (policy && policy.workspaceId !== workspaceId) {
    throw new Error("The returned policy does not belong to this workspace. Reload to try again.");
  }
  return policy;
}

export function ExecutionPolicySection({
  canManage,
  workspaceId,
}: {
  canManage: boolean;
  workspaceId: string;
}) {
  return (
    <FactorySettingsForm section="executionPolicy">
      {(revision) => (
        <ExecutionPolicyControls
          canManage={canManage}
          key={workspaceId}
          revision={revision}
          workspaceId={workspaceId}
        />
      )}
    </FactorySettingsForm>
  );
}

function ExecutionPolicyControls({
  canManage,
  revision,
  workspaceId,
}: {
  canManage: boolean;
  revision: FactorySettingsFormRevision | null;
  workspaceId: string;
}) {
  const descriptionId = useId();
  const [loadRevision, setLoadRevision] = useState(0);
  const factory = revision !== null;
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    factory ? "ready" : "loading",
  );
  const [policy, setPolicy] = useState<ExecutionPolicy | null>(null);
  const initialRequirements = revision?.snapshot.executionPolicy ?? newRequirements;
  const [draft, setDraft] = useState(() => toDraft(initialRequirements));
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [conflict, setConflict] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);

  useEffect(() => {
    if (factory) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/workspaces/${workspaceId}/execution-policy`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const saved = readPolicy(await readResponseJson(response), workspaceId);
        if (controller.signal.aborted) return;
        setPolicy(saved);
        setDraft(toDraft(saved?.requirements ?? newRequirements));
        setConflict(false);
        setLoadState("ready");
      } catch (error) {
        if (controller.signal.aborted) return;
        setLoadState("error");
        setMessage({
          kind: "error",
          text: error instanceof Error ? error.message : "Execution policy could not be loaded.",
        });
      }
    }
    void load();
    return () => controller.abort();
  }, [factory, loadRevision, workspaceId]);

  const save = useApiAction<{ policy: ExecutionPolicy }, [ExecutionRequirements]>({
    call: async (requirements) => {
      const response = await fetch(`/api/workspaces/${workspaceId}/execution-policy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision: policy?.revision ?? 0,
          requirements,
        }),
      });
      if (response.status === 409) {
        setConflict(true);
        return Response.json(
          {
            error: "The execution policy changed. Reload the saved policy before editing again.",
          },
          { status: 409 },
        );
      }
      return response;
    },
    errorText: "Execution policy could not be saved.",
    onSuccess: (payload) => {
      const saved = readPolicy(payload, workspaceId);
      if (!saved) throw new Error("The saved execution policy was missing from the response.");
      setPolicy(saved);
      setDraft(toDraft(saved.requirements));
    },
    setFlashMessage: setMessage,
    successText: "Execution policy saved. New sessions use these limits.",
  });

  function reload() {
    setLoadState("loading");
    setMessage(null);
    setLoadRevision((revision) => revision + 1);
  }

  function update<K extends keyof PolicyDraft>(key: K, value: PolicyDraft[K]) {
    const next = { ...draft, [key]: value };
    setDraft(next);
    revision?.setDirty(JSON.stringify(next) !== JSON.stringify(toDraft(initialRequirements)));
    setMessage(null);
  }

  const isBusy = save.isBusy || Boolean(revision?.busy);
  const dirty =
    loadState === "ready" &&
    JSON.stringify(draft) !== JSON.stringify(toDraft(policy?.requirements ?? newRequirements));
  useBlockPersonalSettings(canManage && !factory && (save.isBusy || dirty));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || conflict || isBusy || loadState !== "ready") return;
    setMessage(null);
    const parsed = executionRequirementsSchema.safeParse({
      version: draft.version,
      maxRepairAttempts: draft.maxRepairAttempts === "" ? null : Number(draft.maxRepairAttempts),
      maxExecutionMs:
        draft.maxExecutionMinutes === ""
          ? null
          : Math.round(Number(draft.maxExecutionMinutes) * 60_000),
      maxTotalTokens: draft.maxTotalTokens === "" ? null : Number(draft.maxTotalTokens),
      maxCostUsd: draft.maxCostUsd === "" ? null : Number(draft.maxCostUsd),
    });
    if (!parsed.success) {
      setMessage({
        kind: "error",
        text: parsed.error.issues[0]?.message ?? "Check policy fields.",
      });
      return;
    }
    if (!revision) {
      await save.run(parsed.data);
      return;
    }

    setSavingDraft(true);
    try {
      const saved = await revision.save({ kind: "execution-policy", requirements: parsed.data });
      setDraft(toDraft(saved.executionPolicy ?? newRequirements));
      revision.setDirty(false);
    } catch (error) {
      setMessage({
        kind: "error",
        text: error instanceof Error ? error.message : "Execution policy could not be saved.",
      });
    } finally {
      setSavingDraft(false);
    }
  }

  return (
    <section
      aria-labelledby={`${descriptionId}-title`}
      className={
        factory
          ? "mt-8 space-y-5 border-t border-border pt-6"
          : "ui-sheet mt-6 min-w-0 space-y-4 p-3 sm:p-4"
      }
    >
      <div className="max-w-2xl space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h4
            className={`${factory ? "text-[15px]" : "text-base"} font-semibold text-foreground`}
            id={`${descriptionId}-title`}
          >
            Execution policy
          </h4>
          <span className="text-xs text-muted">
            {!factory &&
              (policy
                ? `Revision ${policy.revision}`
                : loadState === "ready"
                  ? "Not configured"
                  : "")}
          </span>
        </div>
        <p className="text-[13px] leading-5 text-muted" id={descriptionId}>
          {factory
            ? "Publish the factory draft to apply these limits to new sessions. "
            : "New sessions use the saved limits. Existing sessions keep their current limits. "}
          Wallie enforces repair and run-time limits. A run may cross a token or cost limit before
          Wallie can measure it. If Wallie can’t measure final usage for a set limit, the session
          can’t run again.
        </p>
      </div>

      {loadState === "loading" ? (
        <p aria-busy="true" className="text-sm text-muted" role="status">
          Loading execution policy…
        </p>
      ) : null}
      {loadState === "ready" ? (
        <form
          aria-describedby={descriptionId}
          aria-label="Execution policy"
          className="space-y-5"
          onSubmit={submit}
        >
          {!canManage ? (
            <p className="text-[13px] text-muted">
              Only workspace owners and admins can change execution policies.
            </p>
          ) : null}
          <fieldset className="space-y-5" disabled={!canManage || isBusy || conflict}>
            <legend className="sr-only">Execution limits</legend>
            <div className="grid gap-5 md:grid-cols-2">
              <label className="block space-y-1.5 text-[13px] font-medium text-foreground">
                <span>Maximum repair attempts</span>
                <input
                  className="ui-input"
                  max={100}
                  min={0}
                  name="maxRepairAttempts"
                  onChange={(event) => update("maxRepairAttempts", event.target.value)}
                  required
                  step={1}
                  type="number"
                  value={draft.maxRepairAttempts}
                />
                <span className="block text-xs font-normal leading-5 text-muted">
                  Zero permits initial and normal stage executions, but no repair attempts.
                </span>
              </label>
              <label className="block space-y-1.5 text-[13px] font-medium text-foreground">
                <span>Maximum agent execution time (minutes)</span>
                <input
                  className="ui-input"
                  max={1440}
                  min={1 / 60}
                  name="maxExecutionMinutes"
                  onChange={(event) => update("maxExecutionMinutes", event.target.value)}
                  required
                  step="any"
                  type="number"
                  value={draft.maxExecutionMinutes}
                />
                <span className="block text-xs font-normal leading-5 text-muted">
                  One second to 24 hours, summed across actual agent runs and excluding review idle
                  time.
                </span>
              </label>
              <label className="block space-y-1.5 text-[13px] font-medium text-foreground">
                <span>Maximum total tokens (optional)</span>
                <input
                  className="ui-input"
                  max={1_000_000_000_000}
                  min={1}
                  name="maxTotalTokens"
                  onChange={(event) => update("maxTotalTokens", event.target.value)}
                  placeholder="No token limit"
                  step={1}
                  type="number"
                  value={draft.maxTotalTokens}
                />
                <span className="block text-xs font-normal leading-5 text-muted">
                  Leave blank for no token cap. Enforcement depends on provider telemetry.
                </span>
              </label>
              <label className="block space-y-1.5 text-[13px] font-medium text-foreground">
                <span>Maximum cost in USD (optional)</span>
                <input
                  className="ui-input"
                  max={1_000_000}
                  min={0.000001}
                  name="maxCostUsd"
                  onChange={(event) => update("maxCostUsd", event.target.value)}
                  placeholder="No spend limit"
                  step="any"
                  type="number"
                  value={draft.maxCostUsd}
                />
                <span className="block text-xs font-normal leading-5 text-muted">
                  Leave blank for no cost cap. Missing finalized cost never counts as zero.
                </span>
              </label>
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-3">
            {canManage ? (
              <button className="ui-button-primary" disabled={isBusy || conflict} type="submit">
                <ActionButtonLabel
                  idle={
                    factory
                      ? "Save to draft"
                      : policy
                        ? "Save execution policy"
                        : "Create execution policy"
                  }
                  pending={save.isBusy || savingDraft}
                  pendingLabel="Saving…"
                />
              </button>
            ) : null}
            {!factory ? (
              <button
                className="ui-button-secondary"
                disabled={save.isBusy}
                onClick={reload}
                type="button"
              >
                {dirty ? "Discard edits and reload" : "Reload saved policy"}
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
      {loadState === "error" ? (
        <button className="ui-button-secondary" onClick={reload} type="button">
          Retry loading policy
        </button>
      ) : null}
      <InlineActionMessage message={message} />
    </section>
  );
}
