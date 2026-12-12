import "server-only";

import { Suspense } from "react";

import { ContentSection } from "@/components/ui/page-sections";
import {
  FACTORY_DETAILS_ANCHOR,
  FACTORY_MEMBERS_ANCHOR,
} from "@/features/factories/factory-management-links";
import type { GovernanceScope } from "@/features/factory-governance/governance-data";
import {
  FactoryDetailsIsland,
  FactoryMembersIsland,
} from "@/features/settings/islands/factory-management-island";
import { loadFactoryManagementMembers } from "@/features/settings/workspace-factory-management";
import { WorkspaceSettingsLoadError } from "@/features/settings/workspace-settings-load-error";

type PeopleScope = Pick<GovernanceScope, "factory" | "supabase" | "workspaceId" | "workspaceSlug">;

/**
 * The Access page only resolves factories the viewer manages, but each section checks again so it
 * never renders an editor the API routes would refuse.
 */
function manageable({ factory }: PeopleScope) {
  return factory.canManage === true && factory.status === "active";
}

function Unavailable({ label }: { label: string }) {
  return (
    <p className="ui-sheet type-secondary p-4 text-muted sm:p-5" role="status">
      {label} unavailable. This factory may be unavailable, or you may not have access to manage it.
    </p>
  );
}

async function MembersRoster({ scope }: { scope: PeopleScope }) {
  const members = await loadFactoryManagementMembers(
    scope.supabase,
    scope.workspaceId,
    scope.factory.id,
  );
  if (!members) return <WorkspaceSettingsLoadError label="factory members" />;
  return (
    <div className="ui-sheet min-w-0 p-4 sm:p-5">
      <FactoryMembersIsland
        key={scope.factory.id}
        factory={scope.factory}
        members={members}
        workspaceId={scope.workspaceId}
      />
    </div>
  );
}

/** People access: workspace members with a member or manager role in this factory. */
export function FactoryMembersSection({ scope }: { scope: PeopleScope }) {
  return (
    <ContentSection
      className="scroll-mt-24"
      description="People in this workspace who can use this factory. Managers can also change its access and details."
      headingId={`${FACTORY_MEMBERS_ANCHOR}-heading`}
      id={FACTORY_MEMBERS_ANCHOR}
      title="Members"
    >
      {manageable(scope) ? (
        <Suspense
          fallback={
            <p
              aria-busy="true"
              className="ui-sheet type-secondary p-4 text-muted sm:p-5"
              role="status"
            >
              Loading factory members…
            </p>
          }
        >
          <MembersRoster scope={scope} />
        </Suspense>
      ) : (
        <Unavailable label="Factory members" />
      )}
    </ContentSection>
  );
}

/** The factory's own name, slug and archive. Restore lives with the workspace factory list. */
export function FactoryDetailsSection({ scope }: { scope: PeopleScope }) {
  return (
    <ContentSection
      className="scroll-mt-24"
      description="The name and slug people see for this factory, and archiving it."
      headingId={`${FACTORY_DETAILS_ANCHOR}-heading`}
      id={FACTORY_DETAILS_ANCHOR}
      title="Factory details"
    >
      {manageable(scope) ? (
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <FactoryDetailsIsland
            key={scope.factory.id}
            factory={scope.factory}
            workspaceId={scope.workspaceId}
            workspaceSlug={scope.workspaceSlug}
          />
        </div>
      ) : (
        <Unavailable label="Factory details" />
      )}
    </ContentSection>
  );
}
