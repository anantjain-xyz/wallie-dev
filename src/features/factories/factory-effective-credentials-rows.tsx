"use client";

import { MetadataItem } from "@/components/ui/page-shell";
import {
  agentProviderLabel,
  runsAsText,
  sandboxProviderLabel,
} from "@/features/factories/effective-credentials-copy";
import { effectiveCredentialsLinks } from "@/features/factories/effective-credentials-links";
import {
  combinedSandboxStatus,
  credentialChip,
  credentialLink,
  credentialsByProvider,
  sandboxChip,
  sandboxLink,
  StatusWithLink,
} from "@/features/factories/effective-credentials-status";
import type { FactoryEffectiveCredentialsRelease } from "@/lib/factory-definitions/effective-credentials-contracts";

/**
 * The "Sandbox" and "Runs as" rows with live status. Loaded on demand by
 * `FactoryEffectiveCredentials`, so chips stay out of the Overview's first load.
 */
export function EffectiveCredentialsRows({
  factoryId,
  release,
  workspaceSlug,
}: {
  factoryId: string;
  release: FactoryEffectiveCredentialsRelease;
  workspaceSlug: string;
}) {
  const { manager, mode, sandboxProvider } = release;
  const credentials = credentialsByProvider(release.runtimes);
  const sandboxStatuses = release.runtimes.flatMap(({ sandbox }) => (sandbox ? [sandbox] : []));
  const sandbox = manager && sandboxStatuses.length ? combinedSandboxStatus(sandboxStatuses) : null;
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
            <span>
              {runsAsText(
                mode,
                credentials.map(({ provider }) => provider),
              )}
            </span>
            {credentials.map(({ provider, credential }) =>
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
            )}
          </span>
        }
      />
    </>
  );
}
