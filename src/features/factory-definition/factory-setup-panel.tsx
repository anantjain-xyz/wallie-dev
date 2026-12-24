"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { fetchFactoryEditor } from "@/features/factory-definition/editor-requests";
import type { FactoryEditorSnapshot } from "@/lib/factory-definitions/editor-contracts";
import {
  factorySetupRepositoryOptionsSchema,
  type FactorySetupAction,
  type FactorySetupSnapshot,
} from "@/lib/factory-definitions/setup-contracts";
import { serialFactorySetupBlockers } from "@/lib/factory-definitions/setup-readiness";
import { workspaceIntegrationsPath } from "@/lib/routes";
import type { SandboxProvider } from "@/lib/sandbox/types";

const providerLabels = {
  daytona: "Daytona",
  e2b: "E2B",
  vercel: "Vercel Sandbox",
} satisfies Record<SandboxProvider, string>;

export function FactorySetupPanel({
  api,
  snapshot,
  setup,
  busy,
  pending,
  refresh,
  dirty,
  onProvision,
  workspaceSlug,
}: {
  api: string;
  snapshot: FactoryEditorSnapshot;
  setup: FactorySetupSnapshot;
  busy: boolean;
  pending: boolean;
  refresh: number;
  dirty: boolean;
  onProvision: (action: FactorySetupAction) => Promise<void>;
  workspaceSlug: string;
}) {
  const { repositories, hasPipeline, pipelineAvailable, enabledSandboxProviders } = setup;
  const { published, draft, baseline, readySandboxProviders } = snapshot;
  const scopedRepo = (id: string | undefined) => repositories.find((repo) => repo.id === id);
  const configuredRepositoryId =
    published?.bundle.repositoryId ?? draft?.bundle.repositoryId ?? baseline?.source.repository;
  const displayedRepository = configuredRepositoryId
    ? scopedRepo(configuredRepositoryId)
    : repositories.length === 1
      ? repositories[0]
      : undefined;
  const edition = draft?.source ?? baseline?.source;
  const runtimeProvider = (draft?.source ?? published?.source ?? baseline?.source)?.sandboxProvider;
  const blockers = serialFactorySetupBlockers({
    definition: published?.bundle ?? null,
    repositoryIds: repositories.map(({ id }) => id),
    pipelineAvailable,
    connectedSandboxProviders: readySandboxProviders,
  });
  const needsRepository = repositories.length === 0;
  const needsPipeline = !hasPipeline && !needsRepository;
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const githubHref = workspaceIntegrationsPath(workspaceSlug, "github");
  const sandboxUnready = runtimeProvider && !readySandboxProviders.includes(runtimeProvider);

  return (
    <section aria-labelledby="factory-setup" className="ui-sheet mb-5 min-w-0 space-y-3 p-4">
      <h2 className="type-section-title scroll-mt-20" id="factory-setup" tabIndex={-1}>
        Setup
      </h2>
      <dl className="grid max-w-2xl divide-y divide-border rounded-content border border-border text-sm sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <div className="min-w-0 px-3 py-2">
          <dt className="type-label text-muted">Repository</dt>
          <dd className="break-words font-medium">
            {displayedRepository?.fullName ??
              (published || draft
                ? "Unavailable"
                : needsRepository
                  ? "Not assigned"
                  : "Choose in the editor")}
          </dd>
        </div>
        <div className="min-w-0 px-3 py-2">
          <dt className="type-label text-muted">Serial pipeline</dt>
          <dd className="font-medium">
            {!pipelineAvailable
              ? published || draft
                ? "Unavailable"
                : "Not created"
              : published
                ? `Release #${snapshot.activationNumber}`
                : "No release"}
          </dd>
        </div>
      </dl>
      {published && blockers.includes("repository_unavailable") ? (
        <p className="type-secondary text-warning">
          The release’s repository is no longer available to this factory. Choose a connected
          repository, then save, test, and publish a draft.
        </p>
      ) : draft && !scopedRepo(draft.bundle.repositoryId) ? (
        <p className="type-secondary text-warning">
          The draft repository is no longer available to this factory. Choose a connected repository
          before saving.
        </p>
      ) : null}
      {!pipelineAvailable && (published || draft) ? (
        <p className="type-secondary text-warning">
          The selected pipeline is unavailable.
          {hasPipeline ? " Choose another pipeline in Stages." : ""}
        </p>
      ) : null}
      {sandboxUnready ? (
        <p className="type-secondary text-warning">
          {enabledSandboxProviders.includes(runtimeProvider) ? (
            <>
              <Link
                className="underline underline-offset-2"
                href={workspaceIntegrationsPath(workspaceSlug, "sandbox")}
              >
                Connect {providerLabels[runtimeProvider]}
              </Link>{" "}
              or choose a connected sandbox in Runtime.
            </>
          ) : (
            <>
              {providerLabels[runtimeProvider]} is disabled. Choose an available sandbox in Runtime.
            </>
          )}
        </p>
      ) : published && blockers.includes("sandbox_unavailable") ? (
        <p className="type-secondary text-warning">
          The release’s sandbox is unavailable. Reconnect it or save, test, and publish a draft with
          a connected sandbox.
        </p>
      ) : null}
      {needsRepository ? (
        <RepositoryAssignment
          api={api}
          busy={busy || dirty}
          key={refresh}
          onAssign={(repositoryId) => onProvision({ action: "assign-repository", repositoryId })}
          pending={pending}
          githubHref={githubHref}
        />
      ) : needsPipeline ? (
        <div className="space-y-2">
          <Button
            className="ui-button-primary"
            disabled={busy || dirty}
            onClick={() => void onProvision({ action: "create-pipeline" })}
            type="button"
          >
            <ActionButtonLabel idle="Create pipeline" pending={pending} pendingLabel="Creating…" />
          </Button>
        </div>
      ) : (
        <>
          {!published && pipelineAvailable && edition?.stages.length ? (
            <p className="type-secondary text-muted">
              Save and test a draft, then publish it before starting sessions in this factory.
            </p>
          ) : null}
          <details onToggle={(event) => setAssignmentOpen(event.currentTarget.open)}>
            <summary className="w-fit cursor-pointer py-1 text-sm font-medium">
              Assign another repository
            </summary>
            {assignmentOpen ? (
              <RepositoryAssignment
                api={api}
                busy={busy || dirty}
                key={`${repositories.length}:${refresh}`}
                onAssign={(repositoryId) =>
                  onProvision({ action: "assign-repository", repositoryId })
                }
                pending={pending}
                githubHref={githubHref}
              />
            ) : null}
          </details>
        </>
      )}
      {(needsRepository || needsPipeline || assignmentOpen) && dirty ? (
        <p className="type-secondary text-muted">
          Save or discard your edits before changing setup.
        </p>
      ) : null}
    </section>
  );
}

function RepositoryAssignment({
  api,
  busy,
  onAssign,
  pending,
  githubHref,
}: {
  api: string;
  busy: boolean;
  onAssign: (repositoryId: string) => Promise<void>;
  pending: boolean;
  githubHref: string;
}) {
  const selectId = useId();
  const [selected, setSelected] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<
    { repositories: { id: string; fullName: string }[] } | { error: string } | null
  >(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetchFactoryEditor(`${api}/setup`, factorySetupRepositoryOptionsSchema, { signal }).then(
      (options) => {
        if (!signal.aborted) setResult(options);
      },
      () => {
        if (!signal.aborted) setResult({ error: "Couldn’t load connected repositories." });
      },
    );
    return () => controller.abort();
  }, [api, attempt]);

  if (!result)
    return (
      <p className="type-secondary text-muted" role="status">
        Loading connected repositories…
      </p>
    );
  if ("error" in result) {
    return (
      <div className="space-y-2">
        <p className="type-secondary text-danger" role="alert">
          {result.error}
        </p>
        <Button
          type="button"
          className="ui-button"
          onClick={() => {
            setResult(null);
            setAttempt((current) => current + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (!result.repositories.length) {
    return (
      <div className="space-y-2">
        <p className="type-secondary text-muted">
          No connected repositories are available to assign.
        </p>
        <Link className="text-accent underline underline-offset-2" href={githubHref}>
          Connect a repository
        </Link>
      </div>
    );
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (selected && !busy) void onAssign(selected);
      }}
    >
      <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-end">
        <div className="min-w-0 flex-1 space-y-1 sm:max-w-96">
          <label className="block text-sm font-medium" htmlFor={selectId}>
            Connected repository
          </label>
          <select
            aria-describedby={`${selectId}-effect`}
            className="ui-input w-full"
            disabled={busy}
            id={selectId}
            onChange={(event) => setSelected(event.target.value)}
            value={selected}
          >
            <option value="">Choose a repository</option>
            {result.repositories.map(({ id, fullName }) => (
              <option key={id} value={id}>
                {fullName}
              </option>
            ))}
          </select>
        </div>
        <Button className="ui-button-primary w-fit" disabled={!selected || busy} type="submit">
          <ActionButtonLabel idle="Assign repository" pending={pending} pendingLabel="Assigning…" />
        </Button>
      </div>
      <p className="type-secondary text-muted" id={`${selectId}-effect`}>
        Moves this repository to this factory. It won’t change the published default repository.
      </p>
    </form>
  );
}
