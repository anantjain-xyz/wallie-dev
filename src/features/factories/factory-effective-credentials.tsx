"use client";

import { useEffect, useState, type ComponentType, type ReactNode } from "react";

import {
  runsAsText,
  sandboxProviderLabel,
  type CredentialMode,
} from "@/features/factories/effective-credentials-copy";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import type { FactoryEffectiveCredentialsRelease } from "@/lib/factory-definitions/effective-credentials-contracts";

type RowsProps = {
  factoryId: string;
  release: FactoryEffectiveCredentialsRelease;
  workspaceSlug: string;
};

type Result =
  | { kind: "loading" }
  | { kind: "ready"; Rows: ComponentType<RowsProps>; release: FactoryEffectiveCredentialsRelease }
  | { kind: "failed" };

export function factoryEffectiveCredentialsApiPath(workspaceId: string, factoryId: string) {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/factories/${encodeURIComponent(factoryId)}/effective-credentials`;
}

async function loadRelease(url: string, activationNumber: number, signal: AbortSignal) {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Effective credentials unavailable.");
  // The route's contract is checked in its tests; a light shape check keeps
  // zod out of this page's client bundle.
  const { release } = (await response.json()) as { release?: FactoryEffectiveCredentialsRelease };
  if (
    !release ||
    release.activationNumber !== activationNumber ||
    !Array.isArray(release.runtimes) ||
    release.runtimes.length === 0
  ) {
    throw new Error("The live release changed.");
  }
  return release;
}

/** Same markup as `MetadataItem`, without its copy control in the first load. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ui-metadata-item">
      <dt className="ui-metadata-term">{label}</dt>
      <dd className="ui-metadata-value">{children}</dd>
    </div>
  );
}

/**
 * The live release's "Sandbox" and "Runs as" rows with live status for the
 * signed-in member. Until the status loads (or if it cannot), the rows show
 * what the release names, so they are never empty. The status rows and their
 * chips load on demand with the data.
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
  const url = factoryEffectiveCredentialsApiPath(workspaceId, factoryId);
  // A result belongs to one factory and release. After a switch, the old
  // result is never shown or combined with the new factory's links.
  const requestKey = `${url}#${activationNumber}`;
  const [stored, setStored] = useState<{ key: string; result: Result } | null>(null);
  const result: Result = stored?.key === requestKey ? stored.result : { kind: "loading" };

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      loadRelease(url, activationNumber, controller.signal),
      import("./factory-effective-credentials-rows"),
    ])
      .then(([release, { EffectiveCredentialsRows }]) => {
        if (!controller.signal.aborted) {
          setStored({
            key: requestKey,
            result: { kind: "ready", Rows: EffectiveCredentialsRows, release },
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStored({ key: requestKey, result: { kind: "failed" } });
      });
    // Aborting on change means a slow earlier response never overwrites a newer one.
    return () => controller.abort();
  }, [activationNumber, requestKey, url]);

  if (result.kind === "ready") {
    const { Rows, release } = result;
    return <Rows factoryId={factoryId} release={release} workspaceSlug={workspaceSlug} />;
  }
  return (
    <>
      <Row label="Sandbox">{sandboxProviderLabel(fallback.sandboxProvider)}</Row>
      <Row label="Runs as">
        <span className="flex flex-col items-start gap-1">
          <span>{runsAsText(fallback.mode, [fallback.agentProvider])}</span>
          <span className="text-xs text-muted" role="status">
            {result.kind === "loading"
              ? "Checking…"
              : "Status unavailable. Reload the page to try again."}
          </span>
        </span>
      </Row>
    </>
  );
}
