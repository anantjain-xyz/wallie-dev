import { Suspense } from "react";

import { ButtonLink } from "@/components/ui/button";
import {
  resolveFactorySelection,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import { factoryMembersHref } from "@/features/factories/factory-management-links";
import { CreateFactoryDialog } from "@/features/settings/create-factory-dialog";
import type { SettingsInitialData } from "@/features/settings/data";
import { FactoryManagementToggle } from "@/features/settings/islands/factory-management-navigation";
import { FACTORY_ROW_ANCHOR_PREFIX } from "@/features/settings/factory-row-anchor";
import { Section } from "@/features/settings/settings-ui";
import { WorkspaceSettingsLoadError } from "@/features/settings/workspace-settings-load-error";
import { WorkspaceFactoryManagement } from "@/features/settings/workspace-factory-management";
import {
  workspaceFactoryDefinitionPath,
  workspaceFactoryListPath,
  workspaceSessionsPath,
} from "@/lib/routes";
import { cn } from "@/lib/utils";

type WorkspaceFactoriesSectionProps = {
  canManage: boolean;
  factories: Promise<readonly FactorySelectionOption[]>;
  requestedManagement?: string;
  requestedSetup?: string | string[];
  workspace: Pick<SettingsInitialData["workspace"], "id" | "name" | "slug">;
};

async function FactoryList({
  canManage,
  factories,
  requestedManagement,
  requestedSetup,
  workspaceSlug,
}: Pick<
  WorkspaceFactoriesSectionProps,
  "canManage" | "factories" | "requestedManagement" | "requestedSetup"
> & {
  workspaceSlug: string;
}) {
  const options = await factories.catch(() => null);
  if (options === null) return <WorkspaceSettingsLoadError label="factories" />;

  const selection =
    requestedSetup === undefined
      ? null
      : resolveFactorySelection(
          options.filter(({ isDefault, status }) => !isDefault && status === "active"),
          requestedSetup,
        );
  const setup = selection?.kind === "factory" ? selection.factory : null;
  // Active factories are managed on their own Access page (the Settings page forwards
  // `?manageFactory=` there); only an archived factory's restore panel opens in this list.
  const requestedFactory = options.find(
    ({ canManage, id }) => canManage && id === requestedManagement,
  );
  const managementId = requestedFactory?.status === "archived" ? requestedFactory.id : undefined;

  return (
    <div className="space-y-4">
      {setup ? (
        <Section
          actions={
            <>
              {canManage ? (
                <ButtonLink
                  className="ui-button-primary min-h-11 sm:min-h-9"
                  href={`${workspaceFactoryDefinitionPath(workspaceSlug, { factory: setup.id })}#factory-setup`}
                >
                  Open Runtime &amp; Releases setup
                </ButtonLink>
              ) : null}
              <ButtonLink
                className="ui-button min-h-11 sm:min-h-9"
                href={workspaceSessionsPath(workspaceSlug, { factory: setup.id })}
              >
                View sessions
              </ButtonLink>
            </>
          }
          anchorId="factory-setup"
          className="ui-sheet p-4 sm:p-5 [&>header]:mb-0"
          heading="h3"
          tagline={
            canManage
              ? "Assign a repository and publish a pipeline before starting sessions."
              : "Ask a workspace owner or admin to set up this factory."
          }
          title={`Set up ${setup.name}`}
        >
          {null}
        </Section>
      ) : selection ? (
        <Section
          anchorId="factory-setup"
          className="ui-sheet p-4"
          heading="h3"
          title="Factory unavailable"
        >
          <p className="type-secondary text-muted">
            This factory isn’t available for setup here.{" "}
            {options.some(({ isDefault, status }) => !isDefault && status === "active")
              ? "Choose another factory below."
              : "Ask a workspace owner or admin for help."}
          </p>
        </Section>
      ) : null}
      {requestedManagement && !requestedFactory ? (
        <Section
          actions={
            options.some((factory) => factory.canManage) ? (
              <ButtonLink
                className="ui-button min-h-11 sm:min-h-9"
                href={workspaceFactoryListPath(workspaceSlug, setup?.id)}
                prefetch={false}
              >
                Back to factories
              </ButtonLink>
            ) : null
          }
          anchorId="factory-management"
          heading="h3"
          title="Factory management unavailable"
        >
          <p className="type-secondary text-muted">
            This factory may be unavailable, or you may not have access to manage it.
            {options.some((factory) => factory.canManage)
              ? null
              : " Ask a workspace owner or admin for help."}
          </p>
        </Section>
      ) : null}
      {options.length > 0 ? (
        <ul aria-label="Factories" className="ui-sheet divide-y divide-border">
          {options.map((factory) => {
            const open = managementId === factory.id;
            const inline = factory.canManage && factory.status === "archived";
            const panelId = `factory-management-${factory.id}`;
            const nameId = `factory-name-${factory.id}`;
            return (
              <li className="min-w-0" key={factory.id}>
                <div
                  className={cn(
                    "grid scroll-mt-4 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-s-2 border-transparent px-3 py-2.5",
                    open && "border-accent bg-accent-soft",
                  )}
                  id={open ? "factory-management" : `${FACTORY_ROW_ANCHOR_PREFIX}${factory.id}`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="type-body font-medium [overflow-wrap:anywhere]" id={nameId}>
                        {factory.name}
                      </p>
                      {factory.isDefault ? (
                        <span className="rounded-content border border-border px-2 py-0.5 type-label text-muted">
                          Default
                        </span>
                      ) : null}
                      {factory.status === "archived" ? (
                        <span className="rounded-content border border-border px-2 py-0.5 type-label text-muted">
                          Archived
                        </span>
                      ) : null}
                    </div>
                    {factory.slug ? (
                      <>
                        <span className="sr-only">Factory slug: </span>
                        <code
                          className="type-code text-muted [overflow-wrap:anywhere]"
                          translate="no"
                        >
                          {factory.slug}
                        </code>
                      </>
                    ) : null}
                  </div>
                  {inline ? (
                    <FactoryManagementToggle
                      factoryId={factory.id}
                      factoryName={factory.name}
                      open={open}
                      panelId={panelId}
                    />
                  ) : factory.canManage ? (
                    <ButtonLink
                      aria-label={`Manage ${factory.name}`}
                      className="ui-button min-h-11 touch-manipulation sm:min-h-9"
                      href={factoryMembersHref(workspaceSlug, factory.id)}
                      prefetch={false}
                    >
                      Manage
                    </ButtonLink>
                  ) : null}
                </div>
                {inline ? (
                  <div
                    aria-labelledby={nameId}
                    className="border-s-2 border-t border-border border-s-accent px-3 py-3 sm:px-4 sm:py-4"
                    hidden={!open}
                    id={panelId}
                    role="region"
                  >
                    {open ? (
                      <Suspense
                        fallback={
                          <p className="type-secondary text-muted" role="status">
                            Loading factory management…
                          </p>
                        }
                      >
                        <WorkspaceFactoryManagement
                          factoryId={factory.id}
                          workspaceSlug={workspaceSlug}
                        />
                      </Suspense>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ui-sheet px-4 py-3 type-secondary text-muted">
          No factories are available to you. Ask a workspace owner or admin for access.
        </p>
      )}
    </div>
  );
}

export function WorkspaceFactoriesSection({
  canManage,
  factories,
  requestedManagement,
  requestedSetup,
  workspace,
}: WorkspaceFactoriesSectionProps) {
  return (
    <Section
      actions={
        canManage ? (
          <CreateFactoryDialog
            workspaceId={workspace.id}
            workspaceName={workspace.name}
            workspaceSlug={workspace.slug}
          />
        ) : null
      }
      anchorId="factories"
      tagline="Manage a factory’s members and details from its Access page. Archived factories are listed and restored here."
      title="Factories"
    >
      <Suspense
        fallback={
          <p
            aria-busy="true"
            className="ui-sheet px-4 py-3 type-secondary text-muted"
            role="status"
          >
            Loading factories…
          </p>
        }
      >
        <FactoryList
          canManage={canManage}
          factories={factories}
          requestedManagement={requestedManagement}
          requestedSetup={requestedSetup}
          workspaceSlug={workspace.slug}
        />
      </Suspense>
    </Section>
  );
}
