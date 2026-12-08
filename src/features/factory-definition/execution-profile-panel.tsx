"use client";

import { useEffect, useState } from "react";

import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { ExecutionProfileFields } from "@/components/shared/execution-profile-fields";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { DefinitionPanel } from "@/features/factory-definition/definition-sections";
import { fetchFactoryEditor } from "@/features/factory-definition/editor-requests";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import {
  factoryEditorExecutionProfileResponseSchema,
  type FactoryEditorExecutionProfileResponse,
} from "@/lib/factory-definitions/execution-profile-contracts";

import { stageRuntimeNames } from "./stage-runtime";

type Result = { kind: "ready"; value: FactoryEditorExecutionProfileResponse } | { kind: "failed" };

export function FactoryExecutionProfilePanel({
  anchorId = "execution-profile",
  api,
  target,
  refresh,
}: {
  /** Links to `#execution-profile` land on the panel that keeps the default. */
  anchorId?: string;
  api: string;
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
              profile={current.value.profile}
              readiness={current.value.readiness}
            />
            {current.value.stageRuntimes?.length ? (
              <StageRuntimeReadiness
                credentialLabel={
                  current.value.profile.credentialAuthority.kind === "human"
                    ? "Your credential"
                    : "Service credential"
                }
                runtimes={current.value.stageRuntimes}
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

function FactoryProfileMetadata({ profile, readiness }: FactoryEditorExecutionProfileResponse) {
  const authority = profile.credentialAuthority;
  return (
    <>
      <MetadataList>
        <ExecutionProfileFields profile={profile} />
        <MetadataItem
          label="Credential authority"
          value={authority.kind === "human" ? "Session creator" : "Service principal"}
        />
        {authority.kind === "service" && (
          <>
            <MetadataItem
              label="Execution grant"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {authority.grantId} · v{authority.grantVersion}
                </span>
              }
            />
            <MetadataItem
              label="Credential binding"
              value={
                authority.bindingId ? (
                  <span className="[overflow-wrap:anywhere]">{authority.bindingId}</span>
                ) : (
                  "Missing"
                )
              }
            />
          </>
        )}
        {readiness.status === "checked" && (
          <>
            <MetadataItem
              label={authority.kind === "human" ? "Your credential" : "Service credential"}
              value={
                readiness.credential.status === "ready" ? "Ready" : readiness.credential.reason
              }
            />
            <MetadataItem
              label="Primary repository capability"
              value={readiness.sandbox.status === "ready" ? "Ready" : readiness.sandbox.reason}
            />
          </>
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
  credentialLabel,
  runtimes,
  stages,
}: {
  credentialLabel: string;
  runtimes: NonNullable<FactoryEditorExecutionProfileResponse["stageRuntimes"]>;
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
                  <>
                    <MetadataItem
                      label={credentialLabel}
                      value={
                        readiness.credential.status === "ready"
                          ? "Ready"
                          : readiness.credential.reason
                      }
                    />
                    <MetadataItem
                      label="Primary repository capability"
                      value={
                        readiness.sandbox.status === "ready" ? "Ready" : readiness.sandbox.reason
                      }
                    />
                  </>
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
