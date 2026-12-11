"use client";

import { useEffect, useState } from "react";

import { MetadataItem } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { effectiveCredentialsLinks } from "@/features/factories/effective-credentials-links";
import {
  agentProviderLabel,
  combinedSandboxStatus,
  credentialChip,
  credentialLink,
  credentialsByProvider,
  runsAsText,
  sandboxChip,
  sandboxLink,
  sandboxProviderLabel,
  StatusWithLink,
  type CredentialMode,
} from "@/features/factories/effective-credentials-status";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import {
  factoryEffectiveCredentialsResponseSchema,
  type FactoryEffectiveCredentialsRelease,
} from "@/lib/factory-definitions/effective-credentials-contracts";

type Result =
  | { kind: "loading" }
  | { kind: "ready"; release: FactoryEffectiveCredentialsRelease }
  | { kind: "failed" };

export function factoryEffectiveCredentialsApiPath(workspaceId: string, factoryId: string) {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/factories/${encodeURIComponent(factoryId)}/effective-credentials`;
}

/**
 * The live release's "Sandbox" and "Runs as" rows with live status for the
 * signed-in member. Until the status loads (or if it cannot), the rows show
 * what the release names, so they are never empty.
 */
export function FactoryEffectiveCredentials({
  activationNumber,
  factoryId,
  fallback,
  workspaceId,
  workspaceSlug,
}: {
  /** The release the page rendered; a newer live release is not mixed in. */
  activationNumber: number;
  factoryId: string;
  fallback: { mode: CredentialMode; agentProvider: AgentProvider; sandboxProvider: string };
  workspaceId: string;
  workspaceSlug: string;
}) {
  const [result, setResult] = useState<Result>({ kind: "loading" });
  const url = factoryEffectiveCredentialsApiPath(workspaceId, factoryId);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Effective credentials unavailable.");
        const { release } = factoryEffectiveCredentialsResponseSchema.parse(await response.json());
        if (!release || release.activationNumber !== activationNumber) {
          throw new Error("The live release changed.");
        }
        if (!controller.signal.aborted) setResult({ kind: "ready", release });
      } catch {
        if (!controller.signal.aborted) setResult({ kind: "failed" });
      }
    })();
    return () => controller.abort();
  }, [activationNumber, url]);

  const release = result.kind === "ready" ? result.release : null;
  const mode = release?.mode ?? fallback.mode;
  const sandboxProvider = release?.sandboxProvider ?? fallback.sandboxProvider;
  const credentials = release
    ? credentialsByProvider(release.runtimes)
    : [{ provider: fallback.agentProvider, credential: null }];
  const providers = credentials.map(({ provider }) => provider);

  const pending =
    result.kind === "loading" ? (
      <Status compact label="Checking…" value="not_started" />
    ) : result.kind === "failed" ? (
      <Status
        compact
        description="Couldn’t check credential status. Reload the page to try again."
        label="Status unavailable"
        value="not_started"
      />
    ) : null;

  const manager = release?.manager;
  const sandboxStatuses = release?.runtimes.flatMap(({ sandbox }) => (sandbox ? [sandbox] : []));
  const sandbox =
    manager && sandboxStatuses?.length ? combinedSandboxStatus(sandboxStatuses) : null;
  const sandboxStatusChip = sandbox ? sandboxChip(sandbox, sandboxProvider) : null;

  return (
    <>
      <MetadataItem
        label="Sandbox"
        value={
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{sandboxProviderLabel(sandboxProvider)}</span>
            {sandbox && sandboxStatusChip && manager ? (
              <StatusWithLink
                chip={sandboxStatusChip}
                link={sandboxLink(sandbox, sandboxProvider, {
                  sandboxConnection: effectiveCredentialsLinks.sandboxConnection(workspaceSlug),
                  capabilityCheck: effectiveCredentialsLinks.capabilityCheck(
                    workspaceSlug,
                    factoryId,
                    manager,
                  ),
                })}
              />
            ) : null}
          </span>
        }
      />
      <MetadataItem
        label="Runs as"
        value={
          <span className="flex flex-col items-start gap-1">
            <span>{runsAsText(mode, providers)}</span>
            {release
              ? credentials.map(({ provider, credential }) =>
                  credential ? (
                    <StatusWithLink
                      chip={credentialChip(mode, credential, provider)}
                      key={provider}
                      link={credentialLink(mode, credential, provider, {
                        providerAccess: (selected) =>
                          effectiveCredentialsLinks.providerAccess(workspaceSlug, selected),
                        serviceCredentials: manager
                          ? effectiveCredentialsLinks.serviceCredentials(
                              workspaceSlug,
                              factoryId,
                              manager.revisionId,
                            )
                          : undefined,
                      })}
                      prefix={
                        mode === "member" && credentials.length > 1
                          ? agentProviderLabel(provider)
                          : undefined
                      }
                    />
                  ) : null,
                )
              : pending}
          </span>
        }
      />
    </>
  );
}
