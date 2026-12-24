"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useState } from "react";

import { TimeDisplay } from "@/components/shared/time-display";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonAnchor } from "@/components/ui/button";
import { Status, type StatusValue } from "@/components/ui/status";
import { runtimeLabel } from "@/features/factory-definition/stage-runtime";
import { capabilityNames } from "@/features/onboarding/check-presentation";
import { failedCheckMessage } from "@/features/settings/sandbox-capability-section";
import type { FlashMessage } from "@/features/settings/settings-types";
import { settingsMinorHeadingClass } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import {
  factoryConnectionCheckStatus,
  type FactoryConnectionCheckDefinition,
  type FactoryConnectionCheckFactory,
  type FactoryConnectionCheckRuntime,
  type FactoryConnectionCheckStatus,
  type SandboxConnectionFactoryChecksResponse,
} from "@/lib/factory-definitions/connection-check-contracts";
import { workspaceFactoryDefinitionPath } from "@/lib/routes";
import type {
  SandboxCapabilityCheckLatestResponse,
  SandboxCapabilityCheckResponse,
  SandboxCapabilityCheckState,
} from "@/lib/sandbox-capabilities/contracts";
import type { SandboxProvider } from "@/lib/sandbox";

const POLL_INTERVAL_MS = 2000;

const statusPresentation = {
  failed: { label: "Failed", value: "blocked" },
  never_run: { label: "Never run", value: "not_started" },
  passing: { label: "Passing", value: "healthy" },
  running: { label: "Running", value: "running" },
  stale: { label: "Stale", value: "needs_attention" },
} as const satisfies Record<FactoryConnectionCheckStatus, { label: string; value: StatusValue }>;

type SandboxFactoryChecksProps = {
  active: boolean;
  canManage: boolean;
  connectionRevision: string | null;
  provider: SandboxProvider;
  providerLabel: string;
  setFlashMessage: (message: FlashMessage) => void;
  workspaceId: string;
  workspaceSlug: string;
};

type LoadState =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "ready"; data: SandboxConnectionFactoryChecksResponse };

/**
 * The factories that run on one sandbox connection, each with its capability
 * check for the connected revision and a Run check button. Every check boots a
 * real sandbox, so nothing runs until a manager clicks Run check.
 */
export function SandboxFactoryChecks({
  active,
  canManage,
  connectionRevision,
  provider,
  providerLabel,
  setFlashMessage,
  workspaceId,
  workspaceSlug,
}: SandboxFactoryChecksProps) {
  const headingId = useId();
  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    setState({ phase: "loading" });
    void (async () => {
      try {
        const response = await fetch(
          `/api/workspaces/${workspaceId}/sandbox-connections/${provider}/factory-checks`,
          { cache: "no-store", signal: controller.signal },
        );
        const body = (await response
          .json()
          .catch(() => null)) as SandboxConnectionFactoryChecksResponse | null;
        if (!response.ok || !body || !Array.isArray(body.factories)) throw new Error();
        if (!controller.signal.aborted) setState({ phase: "ready", data: body });
      } catch {
        if (!controller.signal.aborted) setState({ phase: "error" });
      }
    })();
    return () => controller.abort();
    // A replaced connection has a new revision, which makes earlier checks stale.
  }, [canManage, connectionRevision, provider, reload, workspaceId]);

  if (!canManage) {
    return active ? (
      <p className="text-xs leading-5 text-muted">
        A workspace owner or admin can run sandbox checks for the factories that use this
        connection.
      </p>
    ) : null;
  }

  if (state.phase === "loading") {
    return (
      <p className="text-xs leading-5 text-muted" role="status">
        Loading factories that use {providerLabel}…
      </p>
    );
  }

  if (state.phase === "error") {
    return (
      <div className="space-y-2">
        <p className="text-xs leading-5 text-danger" role="alert">
          Couldn’t load the factories that use {providerLabel}.
        </p>
        <Button className="ui-button" onClick={() => setReload((value) => value + 1)} type="button">
          Retry loading factories
        </Button>
      </div>
    );
  }

  const { data } = state;
  if (!data.hasFactoryDefinitions) {
    // Legacy workspaces have no factory definition: the workspace check in
    // Verify setup is still the one that gates runs.
    return active ? (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs leading-5 text-muted">
          No factory has a saved definition yet. Run the workspace sandbox check in Verify setup.
        </p>
        <ButtonAnchor className="ui-button" href="#verify">
          Go to sandbox check
        </ButtonAnchor>
      </div>
    ) : null;
  }

  const connection = { provider, revision: data.connectionRevision };

  return (
    <section aria-labelledby={headingId} className="space-y-3 border-t border-border pt-3">
      <div className="space-y-1">
        <h4 className={settingsMinorHeadingClass} id={headingId}>
          Factories using {providerLabel}
        </h4>
        <p className="max-w-[64ch] text-xs leading-5 text-muted">
          A run needs a passing sandbox check for this connection. Replacing the connection makes
          earlier checks stale. Each check starts a real sandbox, so it only runs when you choose
          Run check.
        </p>
      </div>
      {data.factories.length === 0 ? (
        <p className="text-xs leading-5 text-muted" role="status">
          No factory’s live release or draft runs on {providerLabel}.
        </p>
      ) : (
        <ul aria-label={`Factories using ${providerLabel}`} className="space-y-3">
          {data.factories.map((factory) => (
            <FactoryChecks
              connection={connection}
              factory={factory}
              key={factory.id}
              setFlashMessage={setFlashMessage}
              workspaceId={workspaceId}
              workspaceSlug={workspaceSlug}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function FactoryChecks({
  connection,
  factory,
  setFlashMessage,
  workspaceId,
  workspaceSlug,
}: {
  connection: { provider: SandboxProvider; revision: string | null };
  factory: FactoryConnectionCheckFactory;
  setFlashMessage: (message: FlashMessage) => void;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const headingId = useId();
  // One check at a time per factory: each check boots its own sandbox.
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const onBusyChange = useCallback((key: string, value: boolean) => {
    setBusy((current) => {
      if (current.has(key) === value) return current;
      const next = new Set(current);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  return (
    <li
      aria-labelledby={headingId}
      className="min-w-0 space-y-3 rounded-content border border-border p-3"
    >
      <h5
        className="text-[13px] font-semibold text-foreground [overflow-wrap:anywhere]"
        id={headingId}
      >
        {factory.name}
      </h5>
      {factory.definitions.map((definition) => (
        <DefinitionChecks
          busy={busy}
          connection={connection}
          definition={definition}
          factory={factory}
          key={`${definition.kind}:${definition.id}`}
          onBusyChange={onBusyChange}
          setFlashMessage={setFlashMessage}
          workspaceId={workspaceId}
          workspaceSlug={workspaceSlug}
        />
      ))}
    </li>
  );
}

function definitionLabel(definition: FactoryConnectionCheckDefinition) {
  return definition.kind === "revision"
    ? `Live release${definition.activationNumber ? ` #${definition.activationNumber}` : ""}`
    : "Unpublished draft";
}

function DefinitionChecks({
  busy,
  connection,
  definition,
  factory,
  onBusyChange,
  setFlashMessage,
  workspaceId,
  workspaceSlug,
}: {
  busy: ReadonlySet<string>;
  connection: { provider: SandboxProvider; revision: string | null };
  definition: FactoryConnectionCheckDefinition;
  factory: FactoryConnectionCheckFactory;
  onBusyChange: (key: string, busy: boolean) => void;
  setFlashMessage: (message: FlashMessage) => void;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const factoryHref = `${workspaceFactoryDefinitionPath(workspaceSlug, {
    factory: factory.id,
    ...(definition.kind === "draft" ? { draft: definition.id } : { revision: definition.id }),
    capabilityRepository: definition.repository.id,
  })}#capability-check`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-xs text-muted [overflow-wrap:anywhere]">
          <span className="font-medium text-foreground">{definitionLabel(definition)}</span>
          {" · "}
          {definition.repository.fullName ?? "Repository unavailable"}
        </p>
        <Link className="text-xs font-medium text-accent underline" href={factoryHref}>
          Open in Factory
          <span className="sr-only">
            {` (${factory.name}, ${definitionLabel(definition).toLowerCase()})`}
          </span>
        </Link>
      </div>
      <ul className="divide-y divide-border rounded-content border border-border">
        {definition.runtimes.map((runtime) => {
          const key = `${definition.kind}:${definition.id}:${runtime.provider}:${runtime.model}`;
          return (
            <RuntimeCheck
              blocked={[...busy].some((other) => other !== key)}
              busyKey={key}
              connection={connection}
              definition={definition}
              factory={factory}
              key={key}
              onBusyChange={onBusyChange}
              runtime={runtime}
              setFlashMessage={setFlashMessage}
              workspaceId={workspaceId}
            />
          );
        })}
      </ul>
    </div>
  );
}

function RuntimeCheck({
  blocked,
  busyKey,
  connection,
  definition,
  factory,
  onBusyChange,
  runtime,
  setFlashMessage,
  workspaceId,
}: {
  blocked: boolean;
  busyKey: string;
  connection: { provider: SandboxProvider; revision: string | null };
  definition: FactoryConnectionCheckDefinition;
  factory: FactoryConnectionCheckFactory;
  onBusyChange: (key: string, busy: boolean) => void;
  runtime: FactoryConnectionCheckRuntime;
  setFlashMessage: (message: FlashMessage) => void;
  workspaceId: string;
}) {
  const labelId = useId();
  const [check, setCheck] = useState<SandboxCapabilityCheckState | null>(runtime.latestCheck);
  const [pollError, setPollError] = useState<string | null>(null);
  const endpoint = `/api/workspaces/${workspaceId}/factories/${factory.id}/definition/capability-check`;
  const query = new URLSearchParams({
    [definition.kind === "draft" ? "draftId" : "revisionId"]: definition.id,
    repositoryId: definition.repository.id,
    agentProvider: runtime.provider,
    agentModel: runtime.model,
  }).toString();
  const status = factoryConnectionCheckStatus(check, connection);
  const label = runtimeLabel(runtime);
  const passedText = `Sandbox check passed for ${factory.name}.`;

  const start = useApiAction<SandboxCapabilityCheckResponse>({
    call: () =>
      fetch(endpoint, {
        body: JSON.stringify({
          target: { kind: definition.kind, id: definition.id },
          repositoryId: definition.repository.id,
          runtime: { provider: runtime.provider, model: runtime.model },
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
    errorText: `Couldn’t start the sandbox check for ${factory.name}. Review its repository and this connection.`,
    safeError: {
      unconfirmed:
        "Couldn’t confirm the sandbox check started. Refresh to check its status before trying again.",
    },
    onSuccess: (payload) => {
      if (!payload.check?.id) throw new Error("Missing sandbox check receipt");
      setCheck(payload.check);
      setPollError(null);
    },
    setFlashMessage,
    successText: (payload) =>
      payload.check.status === "running"
        ? `Sandbox check started for ${factory.name}.`
        : payload.check.status === "success"
          ? passedText
          : null,
  });

  const polling = check?.status === "running";
  const busy = start.isBusy || polling;
  useEffect(() => {
    onBusyChange(busyKey, busy);
  }, [busy, busyKey, onBusyChange]);
  useEffect(() => () => onBusyChange(busyKey, false), [busyKey, onBusyChange]);

  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    let inFlight = false;
    const timer = window.setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      const fallback = "Couldn’t refresh the sandbox check. Wallie will try again.";
      try {
        const response = await fetch(`${endpoint}?${query}`, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        });
        const body = (await response.json().catch(() => null)) as
          | (SandboxCapabilityCheckLatestResponse & { error?: string })
          | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !body?.check) {
          setPollError(workspaceActionError(response.status, body) ?? fallback);
          return;
        }
        setPollError(null);
        setCheck(body.check);
        if (body.check.status === "success") {
          setFlashMessage({ kind: "success", text: passedText });
        }
      } catch {
        if (!controller.signal.aborted) setPollError(fallback);
      } finally {
        inFlight = false;
      }
    }, POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [endpoint, passedText, polling, query, setFlashMessage]);

  const presentation = statusPresentation[status];
  const failed = status === "failed" && check ? check : null;
  const failedCapabilities = failed
    ? Object.entries(failed.capabilities).filter(([, result]) => result && !result.ok)
    : [];

  return (
    <li className="space-y-2 px-3 py-2.5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-medium text-foreground [overflow-wrap:anywhere]" id={labelId}>
            {label}
            <span className="sr-only">{` for ${factory.name}, ${definitionLabel(definition).toLowerCase()}`}</span>
          </p>
          {runtime.stageNames.length || runtime.isDefinitionAgent ? (
            <p className="text-xs text-muted [overflow-wrap:anywhere]">
              {runtime.isDefinitionAgent ? "Factory default" : "Stage runtime"}
              {runtime.stageNames.length ? ` · ${runtime.stageNames.join(", ")}` : ""}
            </p>
          ) : null}
          {check && status !== "never_run" ? (
            <p className="text-xs text-muted">
              {status === "running" ? "Started " : "Checked "}
              <TimeDisplay initialNow={check.checkedAt} value={check.checkedAt} />
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          <Status compact label={presentation.label} value={presentation.value} />
          <Button
            aria-describedby={labelId}
            className={status === "passing" ? "ui-button" : "ui-button-primary"}
            disabled={busy || blocked || !connection.revision}
            onClick={() => void start.run()}
            type="button"
          >
            <ActionButtonLabel
              idle="Run check"
              pending={busy}
              pendingLabel={start.isBusy ? "Starting…" : "Checking…"}
            />
          </Button>
        </div>
      </div>
      {status === "stale" ? (
        <p className="text-xs leading-5 text-warning">
          The last check ran against an earlier connection. Run a new check before this factory can
          start runs.
        </p>
      ) : null}
      {blocked && !busy ? (
        <p className="text-xs leading-5 text-muted">
          Another check for this factory is running. Wait for it to finish.
        </p>
      ) : null}
      {failed ? (
        <div className="space-y-1">
          <p className="text-xs leading-5 text-danger" role="alert">
            {failedCheckMessage(failed)}
          </p>
          {failedCapabilities.length ? (
            <p className="text-xs leading-5 text-muted">
              Failed:{" "}
              {failedCapabilities
                .map(([name]) => capabilityNames[name as keyof typeof capabilityNames] ?? name)
                .join(", ")}
            </p>
          ) : null}
        </div>
      ) : null}
      {pollError ? (
        <p className="text-xs leading-5 text-danger" role="alert">
          {pollError}
        </p>
      ) : null}
    </li>
  );
}
