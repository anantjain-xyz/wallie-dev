import { notFound } from "next/navigation";

import {
  WorkspaceScopeForward,
  WorkspaceScopeHandoff,
} from "@/components/app-shell/workspace-scope-context";
import {
  loadWorkspaceRouteForward,
  loadWorkspaceRouteScope,
} from "@/components/app-shell/workspace-scope.server";
import { browseFactoryScopeKey } from "@/lib/factories/browse";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryInboxPage, FactoryInboxUnavailable } from "@/features/factory-inbox/inbox-page";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";
import { FactoryInboxCursorError, loadFactoryInbox } from "@/lib/factories/inbox";
import { factoryInboxKindSchema } from "@/lib/factories/inbox-schema";

import InboxLoading from "./loading";

// Reuse this page's payload for a minute when switching back to the tab. The inbox
// re-verifies itself through realtime recovery as soon as it mounts, so a cached
// first paint is reconciled within a moment. See docs/performance/client-router-cache.md.
export const unstable_dynamicStaleTime = 60;

export default async function InboxPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug }, search] = await Promise.all([params, searchParams]);
  const forward = await loadWorkspaceRouteForward({ route: "inbox", search, workspaceSlug });
  if (forward) {
    return (
      <WorkspaceScopeForward href={forward}>
        <InboxLoading />
      </WorkspaceScopeForward>
    );
  }
  const kind = factoryInboxKindSchema.safeParse(search.kind).data;
  const [{ currentMember, supabase, workspace }, snapshot] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceRouteScope({ route: "inbox", workspaceSlug, search }),
  ]);
  const { factories, scope: selection } = snapshot;
  const handoff = <WorkspaceScopeHandoff snapshot={snapshot} />;
  if (selection.kind === "unavailable")
    return (
      <>
        {handoff}
        <FactoryInboxUnavailable
          factorySelector={
            factories.length > 0 ? (
              <FactorySelector allowAll factories={factories} selectedValue="unavailable" />
            ) : null
          }
          hasActiveFactories={factories.length > 0}
          kind={kind}
          manageFactoriesHref={snapshot.manageFactoriesHref}
          workspaceSlug={workspace.slug}
        />
      </>
    );

  const factoryId = selection.kind === "factory" ? selection.factory.id : null;
  const factoryIds = factoryId ? [factoryId] : factories.map(({ id }) => id);
  const cursor = search.cursor ?? null;
  if (Array.isArray(cursor)) notFound();
  const inbox = await loadFactoryInbox({
    supabase,
    workspaceId: workspace.id,
    factoryIds,
    kind,
    cursor,
  }).catch((error: unknown) => {
    if (error instanceof FactoryInboxCursorError) notFound();
    throw error;
  });

  return (
    <>
      {handoff}
      <FactoryInboxPage
        key={JSON.stringify([workspace.id, factoryId, kind, cursor])}
        cursor={cursor}
        factoryId={factoryId}
        factoryScopeKey={browseFactoryScopeKey(factoryIds)}
        hasActiveFactories={factories.length > 0}
        factorySelector={
          factories.length > 0 ? (
            <FactorySelector allowAll factories={factories} selectedValue={factoryId ?? "all"} />
          ) : null
        }
        initialInbox={inbox}
        initialNow={new Date().toISOString()}
        kind={kind}
        memberId={currentMember.id}
        workspaceId={workspace.id}
        workspaceSlug={workspace.slug}
      />
    </>
  );
}
