"use client";

import { useEffect, useState } from "react";

import { TimeDisplay } from "@/components/shared/time-display";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { SelectField } from "@/components/ui/select";
import { Status, type StatusValue } from "@/components/ui/status";
import {
  capabilityNames,
  sandboxCapabilityDetail,
  sandboxCheckCredentialExpired,
} from "@/features/onboarding/check-presentation";
import type { SettingsPageData } from "@/features/settings/data";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import type {
  SandboxCapabilityCheckLatestResponse,
  SandboxCapabilityCheckResponse,
  SandboxCapabilityCheckState,
} from "@/lib/sandbox-capabilities/contracts";

export type CapabilityRepository = Pick<
  SettingsPageData["github"]["repositories"][number],
  "id" | "fullName" | "isArchived"
>;

type DefinitionTarget = {
  id: string;
  kind: "draft" | "revision";
  repositoryId: string;
  endpoint: string;
  onRepositoryChange?: (repositoryId: string) => void;
  /** Hide the repository control when a parent shows it once for several checks. */
  repositoryHidden?: boolean;
  /**
   * One runtime the definition declares. Omitted checks the definition agent.
   * `labelId` names the element that describes this runtime's check button.
   */
  runtime?: { provider: AgentProvider; model: string; labelId?: string };
};

type SandboxCapabilitySectionProps = {
  definitionTarget?: DefinitionTarget;
  canManage: boolean;
  initialCheck: SettingsPageData["latestSandboxCapabilityCheck"];
  matchesCurrentSetup?: (check: SandboxCapabilityCheckState) => boolean;
  /** Whether the shown check passed and still verifies the current setup; `null` while it loads. */
  onCurrentChange?: (current: boolean | null) => void;
  onCheckChange?: (check: NonNullable<SettingsPageData["latestSandboxCapabilityCheck"]>) => void;
  preferredRepositoryId?: string | null;
  repositories: readonly CapabilityRepository[];
  sandboxConnected: boolean;
  setFlashMessage: (message: FlashMessage) => void;
  workspaceId: string;
};

const sandboxStatusValues = {
  error: "blocked",
  running: "running",
  success: "healthy",
} satisfies Record<SandboxCapabilityCheckState["status"], StatusValue>;

export function resolveSandboxRepositorySelection({
  currentRepositoryId,
  preferredRepositoryId,
  repositories,
}: {
  currentRepositoryId: string;
  preferredRepositoryId?: string | null;
  repositories: readonly CapabilityRepository[];
}) {
  const selectableRepositories = repositories.filter((repository) => !repository.isArchived);
  const hasPreferredRepository = selectableRepositories.some(
    (repository) => repository.id === preferredRepositoryId,
  );

  if (hasPreferredRepository) {
    return preferredRepositoryId ?? "";
  }

  const currentRepositoryStillAvailable = selectableRepositories.some(
    (repository) => repository.id === currentRepositoryId,
  );
  if (currentRepositoryStillAvailable) {
    return currentRepositoryId;
  }

  return selectableRepositories[0]?.id ?? "";
}

export function failedCheckMessage(check: SandboxCapabilityCheckState) {
  if (sandboxCheckCredentialExpired(check)) {
    return "Agent access expired. Reconnect it in Personal → Provider access, then run the sandbox check again.";
  }
  return Object.values(check.capabilities).some((result) => result?.ok === false && result.detail)
    ? "Sandbox check failed. Review the failed capabilities below."
    : "Sandbox check didn’t pass. Review the sandbox connection before trying again.";
}

export function SandboxCapabilitySection({
  canManage,
  definitionTarget,
  initialCheck,
  matchesCurrentSetup,
  onCheckChange,
  onCurrentChange,
  preferredRepositoryId,
  repositories,
  sandboxConnected,
  setFlashMessage,
  workspaceId,
}: SandboxCapabilitySectionProps) {
  const selectableRepositories = repositories.filter((repository) => !repository.isArchived);
  const repositoryOptions = selectableRepositories.map((repository) => ({
    label: repository.fullName,
    value: repository.id,
  }));
  const [selectedRepositoryId, setSelectedRepositoryId] = useState(
    resolveSandboxRepositorySelection({
      currentRepositoryId: "",
      preferredRepositoryId,
      repositories,
    }),
  );
  const [loadedCheck, setCheck] = useState(initialCheck);
  const [loadedTargetQuery, setLoadedTargetQuery] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [pollError, setPollError] = useState<{ checkId: string; message: string } | null>(null);
  const repository = selectableRepositories.find(({ id }) => id === definitionTarget?.repositoryId);
  const endpoint =
    definitionTarget?.endpoint ?? `/api/workspaces/${workspaceId}/sandbox-capability-check`;
  const runtime = definitionTarget?.runtime;
  const targetQuery =
    definitionTarget && repository
      ? new URLSearchParams({
          [definitionTarget.kind === "draft" ? "draftId" : "revisionId"]: definitionTarget.id,
          repositoryId: definitionTarget.repositoryId,
          ...(runtime ? { agentProvider: runtime.provider, agentModel: runtime.model } : {}),
        }).toString()
      : null;
  const loading = targetQuery !== null && targetQuery !== loadedTargetQuery;
  const check =
    !definitionTarget ||
    (targetQuery && !loading && loadedCheck?.githubRepositoryId === definitionTarget.repositoryId)
      ? loadedCheck
      : null;
  const checkedRepository = selectableRepositories.find(
    ({ id }) => id === check?.githubRepositoryId,
  );
  const previousCheck = Boolean(
    check &&
    check.status !== "running" &&
    ((!definitionTarget &&
      selectedRepositoryId &&
      check.githubRepositoryId !== selectedRepositoryId) ||
      (check.status === "success" && matchesCurrentSetup && !matchesCurrentSetup(check))),
  );
  const current = Boolean(check?.status === "success" && !previousCheck);

  useEffect(() => {
    onCurrentChange?.(loading ? null : current);
  }, [current, loading, onCurrentChange]);

  const repositoryIdsKey = selectableRepositories.map((repository) => repository.id).join("|");

  useEffect(() => {
    setSelectedRepositoryId((currentRepositoryId) =>
      resolveSandboxRepositorySelection({
        currentRepositoryId,
        preferredRepositoryId,
        repositories,
      }),
    );
  }, [preferredRepositoryId, repositories, repositoryIdsKey]);

  useEffect(() => {
    if (!targetQuery) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${endpoint}?${targetQuery}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = (await response.json()) as SandboxCapabilityCheckLatestResponse;
        if (!response.ok) throw new Error("Could not load the factory capability check.");
        if (!controller.signal.aborted) {
          setCheck(body.check);
          setLoadFailed(false);
          setPollError(null);
        }
      } catch {
        if (!controller.signal.aborted) {
          setCheck(null);
          setLoadFailed(true);
        }
      } finally {
        if (!controller.signal.aborted) setLoadedTargetQuery(targetQuery);
      }
    })();
    return () => controller.abort();
  }, [endpoint, retry, targetQuery]);

  const runCheck = useApiAction<SandboxCapabilityCheckResponse>({
    call: () =>
      fetch(endpoint, {
        body: JSON.stringify(
          definitionTarget
            ? {
                target: { kind: definitionTarget.kind, id: definitionTarget.id },
                repositoryId: definitionTarget.repositoryId,
                ...(runtime
                  ? { runtime: { provider: runtime.provider, model: runtime.model } }
                  : {}),
              }
            : { repositoryId: selectedRepositoryId || undefined },
        ),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
    errorText:
      "Couldn’t start the sandbox check. Review the selected repository and sandbox connection.",
    safeError: {
      messages: {
        "Sandbox connection update is already in progress. Try again shortly.":
          "Sandbox connection update is already in progress. Try again shortly.",
      },
      unconfirmed:
        "Couldn’t confirm the sandbox check started. Refresh to check its status before trying again.",
    },
    onSuccess: (payload) => {
      if (!payload.check?.id) throw new Error("Missing sandbox check receipt");
      setCheck(payload.check);
      onCheckChange?.(payload.check);
      setPollError(null);
    },
    setFlashMessage,
    successText: (payload) =>
      payload.check.status === "running"
        ? "Sandbox check started."
        : payload.check.status === "success" && (matchesCurrentSetup?.(payload.check) ?? true)
          ? "Sandbox check passed."
          : null,
  });

  const isPolling = check?.status === "running";
  const checkId = check?.id;

  useEffect(() => {
    const repositoryId = check?.githubRepositoryId;
    if (!isPolling || !repositoryId || !checkId) return;
    const controller = new AbortController();
    let polling = false;
    const timer = window.setInterval(async () => {
      if (polling) return;
      polling = true;
      const fallback = "Couldn’t refresh sandbox check status. Wallie will check again.";
      try {
        const response = await fetch(
          `${endpoint}?${targetQuery ?? new URLSearchParams({ repositoryId })}`,
          {
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          },
        );
        const body = (await response.json().catch(() => null)) as
          | (SandboxCapabilityCheckLatestResponse & { error?: string })
          | null;
        if (!response.ok || !body?.check) {
          if (!controller.signal.aborted)
            setPollError({
              checkId,
              message: workspaceActionError(response.status, body) ?? fallback,
            });
          return;
        }
        if (controller.signal.aborted) return;
        const nextCheck = body.check;
        setPollError(null);
        setCheck(nextCheck);
        onCheckChange?.(nextCheck);
        if (nextCheck.status !== "running") {
          window.clearInterval(timer);
          if (nextCheck.status === "success" && (matchesCurrentSetup?.(nextCheck) ?? true)) {
            setFlashMessage({ kind: "success", text: "Sandbox check passed." });
          }
        }
      } catch {
        if (!controller.signal.aborted) setPollError({ checkId, message: fallback });
      } finally {
        polling = false;
      }
    }, 2000);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [
    check?.githubRepositoryId,
    checkId,
    endpoint,
    isPolling,
    matchesCurrentSetup,
    onCheckChange,
    setFlashMessage,
    targetQuery,
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        {definitionTarget?.repositoryHidden ? null : definitionTarget &&
          !definitionTarget.onRepositoryChange ? (
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-muted">Repository</p>
            <p className="break-words text-sm text-foreground">
              {repository?.fullName ?? "Unavailable"}
            </p>
          </div>
        ) : (
          <SelectField
            className="min-w-64 flex-1"
            disabled={
              !canManage ||
              repositoryOptions.length === 0 ||
              Boolean(definitionTarget && runCheck.isBusy)
            }
            fallbackLabel={
              definitionTarget ? "Repository unavailable" : "No repositories available"
            }
            label="Repository"
            onValueChange={definitionTarget?.onRepositoryChange ?? setSelectedRepositoryId}
            options={repositoryOptions}
            value={definitionTarget?.repositoryId ?? selectedRepositoryId}
          />
        )}
        <Button
          aria-describedby={runtime?.labelId}
          className="ui-button-primary"
          disabled={
            !canManage ||
            !sandboxConnected ||
            (definitionTarget ? !repository : repositoryOptions.length === 0) ||
            loading ||
            loadFailed ||
            runCheck.isBusy ||
            isPolling
          }
          onClick={() => void runCheck.run()}
          type="button"
        >
          <ActionButtonLabel
            idle="Run sandbox check"
            pending={runCheck.isBusy || isPolling}
            pendingLabel={runCheck.isBusy ? "Starting…" : "Checking…"}
          />
        </Button>
      </div>
      {!sandboxConnected ? (
        <p className="text-xs leading-5 text-warning">
          Connect a sandbox provider before running a capability check.
        </p>
      ) : null}
      {pollError && pollError.checkId === checkId ? (
        <p className="text-xs text-danger" role="alert">
          {pollError.message}
        </p>
      ) : null}

      {loading ? (
        <p className="text-[13px] leading-6 text-muted" role="status">
          Loading capability check…
        </p>
      ) : definitionTarget && !repository ? (
        <p className="type-secondary text-muted">
          This writer repository is unavailable for the selected factory definition.
        </p>
      ) : loadFailed ? (
        <div className="space-y-2">
          <p className="type-secondary text-danger" role="alert">
            Couldn’t load the factory sandbox check.
          </p>
          <Button
            className="ui-button"
            onClick={() => {
              setLoadedTargetQuery(null);
              setRetry((current) => current + 1);
            }}
            type="button"
          >
            Retry loading check
          </Button>
        </div>
      ) : check ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <p className="text-[13px] font-medium text-foreground [overflow-wrap:anywhere]">
                {previousCheck ? "Previous check" : "Latest check"}
                {checkedRepository ? ` for ${checkedRepository.fullName}` : ""}
              </p>
              {previousCheck ? (
                <Status compact label="Stale" value="needs_attention" />
              ) : (
                <Status compact value={sandboxStatusValues[check.status]} />
              )}
            </div>
            <TimeDisplay
              className="text-xs text-muted"
              initialNow={check.checkedAt}
              value={check.checkedAt}
            />
          </div>
          {previousCheck ? (
            <p className="text-xs text-muted">This result doesn’t verify the selected setup.</p>
          ) : check.status === "error" ? (
            <p className="text-xs leading-5 text-danger" role="alert">
              {failedCheckMessage(check)}
            </p>
          ) : null}
          <div className="grid gap-2 md:grid-cols-2">
            {Object.entries(check.capabilities).map(([name, result]) => {
              const value: StatusValue = result?.ok
                ? "healthy"
                : result?.detail
                  ? "blocked"
                  : "not_started";
              return (
                <div className="rounded-content border border-border px-3 py-2" key={name}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-foreground">
                      {capabilityNames[name as keyof typeof capabilityNames] ?? name}
                    </p>
                    <Status compact value={value} />
                  </div>
                  <p className="mt-1 text-xs leading-5 text-muted">
                    {sandboxCapabilityDetail(result)}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <EmptyState
          density="compact"
          description="Run a check to confirm the sandbox can clone, build and push for this setup."
          illustration="runs-idle"
          surface="embedded"
          title="No sandbox capability check has run yet"
        />
      )}
    </div>
  );
}
