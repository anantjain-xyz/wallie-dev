"use client";

import { useEffect, useState } from "react";

import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { ExecutionProfileFields } from "@/components/shared/execution-profile-fields";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { DefinitionPanel } from "@/features/factory-definition/definition-sections";
import { effectiveCredentialsLinks } from "@/features/factories/effective-credentials-links";
import {
  agentProviderLabel,
  runsAsText,
  type CredentialMode,
} from "@/features/factories/effective-credentials-copy";
import {
  credentialChip,
  credentialLink,
  sandboxChip,
  sandboxLink,
  StatusWithLink,
} from "@/features/factories/effective-credentials-status";
import { fetchFactoryEditor } from "@/features/factory-definition/editor-requests";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import {
  credentialReadinessStatus,
  sandboxReadinessStatus,
} from "@/lib/factory-definitions/effective-credentials-contracts";
import {
  factoryEditorExecutionProfileResponseSchema,
  type FactoryEditorExecutionProfileResponse,
  type ProfileReadiness,
} from "@/lib/factory-definitions/execution-profile-contracts";

import { stageRuntimeNames } from "./stage-runtime";

type Result = { kind: "ready"; value: FactoryEditorExecutionProfileResponse } | { kind: "failed" };

export function FactoryExecutionProfilePanel({
  anchorId = "execution-profile",
  api,
  capabilityAnchorId = "capability-check",
  target,
  refresh,
  workspaceSlug,
}: {
  /** Links to `#execution-profile` land on the panel that keeps the default. */
  anchorId?: string;
  api: string;
  /** The sandbox check panel for the same target, which sandbox status links to. */
  capabilityAnchorId?: string;
  workspaceSlug: string;
  target: Pick<FactoryEditorDocument, "id" | "kind" | "digest"> & {
    bundle?: { stages: readonly { id: string; name: string }[] };
  };
  refresh: number;
}) {
  const { id, kind, digest } = target;
  const stages = target.bundle?.stages ?? [];
  const [result, setResult] = useState<{ key: string; data: Result } | null>(null);
  const query = `${api}/execution-profile?${kind}Id=${id}`;
  const key = `${query}:${digest}:${refresh}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetchFactoryEditor(query, factoryEditorExecutionProfileResponseSchema, { signal })
      .then((value) => {
        if (!signal.aborted) setResult({ key, data: { kind: "ready", value } });
      })
      .catch(() => {
        if (!signal.aborted) setResult({ key, data: { kind: "failed" } });
      });
    return () => controller.abort();
  }, [key, query]);

  const current = result?.key === key ? result.data : null;
  const links = { capabilityAnchorId, workspaceSlug };
  return (
    <DefinitionPanel
      anchorId={anchorId}
      readOnly
      title={
        kind === "draft"
          ? "Execution profile for this draft"
          : "Execution profile for this revision"
      }
      tagline={`${kind === "draft" ? "Saved draft" : "Saved revision"} · ${digest.slice(0, 12)}`}
    >
      <div className="ui-sheet min-w-0 p-4 sm:p-5">
        {current?.kind === "ready" ? (
          <>
            <FactoryProfileMetadata
              links={links}
              profile={current.value.profile}
              readiness={current.value.readiness}
            />
            {current.value.stageRuntimes?.length ? (
              <StageRuntimeReadiness
                links={links}
                mode={
                  current.value.profile.credentialAuthority.kind === "human" ? "member" : "service"
                }
                runtimes={current.value.stageRuntimes}
                sandboxProvider={current.value.profile.sandboxProvider}
                stages={stages}
              />
            ) : null}
          </>
        ) : (
          <p className="type-secondary text-muted" role="status">
            {current?.kind === "failed"
              ? "Couldn’t load the execution profile. Reload the definition to try again."
              : "Checking execution profile…"}
          </p>
        )}
      </div>
    </DefinitionPanel>
  );
}

type ReadinessLinks = {
  capabilityAnchorId: string;
  workspaceSlug: string;
};

/** The viewer's credential (member-run) or the binding (service-run), and the sandbox check. */
function ReadinessItems({
  links,
  mode,
  provider,
  readiness,
  sandboxProvider,
}: {
  links: ReadinessLinks;
  mode: CredentialMode;
  provider: AgentProvider;
  readiness: Extract<ProfileReadiness, { status: "checked" }>;
  sandboxProvider: string;
}) {
  const credential = credentialReadinessStatus(readiness.credential);
  const sandbox = sandboxReadinessStatus(readiness.sandbox);
  const sandboxStatus = sandboxChip(sandbox, sandboxProvider);
  return (
    <>
      <MetadataItem
        label={mode === "member" ? `Your ${agentProviderLabel(provider)} access` : "Binding status"}
        value={
          <StatusWithLink
            chip={credentialChip(mode, credential, provider)}
            link={credentialLink(mode, credential, provider, {
              providerAccess: (selected) =>
                effectiveCredentialsLinks.providerAccess(links.workspaceSlug, selected),
              serviceCredentials: "#service-credentials",
            })}
          />
        }
      />
      {sandboxStatus ? (
        <MetadataItem
          label="Sandbox check"
          value={
            <StatusWithLink
              chip={sandboxStatus}
              link={sandboxLink(sandbox, sandboxProvider, {
                sandboxConnection: effectiveCredentialsLinks.sandboxConnection(links.workspaceSlug),
                capabilityCheck: `#${links.capabilityAnchorId}`,
              })}
            />
          }
        />
      ) : null}
    </>
  );
}

function FactoryProfileMetadata({
  links,
  profile,
  readiness,
}: Pick<FactoryEditorExecutionProfileResponse, "profile" | "readiness"> & {
  links: ReadinessLinks;
}) {
  const authority = profile.credentialAuthority;
  const mode: CredentialMode = authority.kind === "human" ? "member" : "service";
  return (
    <>
      <MetadataList>
        <ExecutionProfileFields profile={profile} />
        <MetadataItem label="Runs as" value={runsAsText(mode, [profile.provider])} />
        {authority.kind === "service" && (
          <>
            <MetadataItem
              label={`Execution grant · v${authority.grantVersion}`}
              copyLabel="Grant ID"
              copyValue={authority.grantId}
            />
            {authority.bindingId ? (
              <MetadataItem
                label="Credential binding"
                copyLabel="Binding ID"
                copyValue={authority.bindingId}
              />
            ) : (
              <MetadataItem label="Credential binding" value="Missing" />
            )}
          </>
        )}
        {readiness.status === "checked" && (
          <ReadinessItems
            links={links}
            mode={mode}
            provider={profile.provider}
            readiness={readiness}
            sandboxProvider={profile.sandboxProvider}
          />
        )}
      </MetadataList>
      {readiness.status === "unavailable" && (
        <p className="type-secondary mt-4 text-muted" role="status">
          {readiness.reason}
        </p>
      )}
    </>
  );
}

/** Stages on their own runtime need their own credential and capability check. */
function StageRuntimeReadiness({
  links,
  mode,
  runtimes,
  sandboxProvider,
  stages,
}: {
  links: ReadinessLinks;
  mode: CredentialMode;
  runtimes: NonNullable<FactoryEditorExecutionProfileResponse["stageRuntimes"]>;
  sandboxProvider: string;
  stages: readonly { id: string; name: string }[];
}) {
  return (
    <section className="mt-6 space-y-3 border-t border-border pt-6">
      <h3 className="text-sm font-semibold text-foreground">Stage runtimes</h3>
      <ul className="space-y-4">
        {runtimes.map((runtime) => {
          const names = stageRuntimeNames(stages, runtime.stageIds);
          const { readiness } = runtime;
          return (
            <li className="min-w-0 space-y-2" key={`${runtime.provider}:${runtime.model}`}>
              <p className="text-[13px] font-medium text-foreground [overflow-wrap:anywhere]">
                {names} {runtime.stageIds.length === 1 ? "stage" : "stages"}
              </p>
              <MetadataList>
                <MetadataItem label="Harness" value={AGENT_PROVIDER_LABELS[runtime.provider]} />
                <MetadataItem
                  label="Model"
                  monospace
                  value={<span className="[overflow-wrap:anywhere]">{runtime.model}</span>}
                />
                {runtime.effort && <MetadataItem label="Effort" value={runtime.effort} />}
                {readiness.status === "checked" && (
                  <ReadinessItems
                    links={links}
                    mode={mode}
                    provider={runtime.provider}
                    readiness={readiness}
                    sandboxProvider={sandboxProvider}
                  />
                )}
              </MetadataList>
              {readiness.status === "unavailable" && (
                <p className="type-secondary text-muted" role="status">
                  {readiness.reason}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
