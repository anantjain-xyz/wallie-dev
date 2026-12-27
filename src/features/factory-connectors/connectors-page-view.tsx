import Link from "next/link";

import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { FactorySelectorSelection } from "@/features/factories/factory-selector";
import { FACTORY_LINEAR_STAGE_ROUTING_ANCHOR } from "@/lib/factory-section-routes";
import { workspaceAutomationPreviewPath, workspacePersonalSlackPath } from "@/lib/routes";

import { ConnectorsFactorySwitch, ConnectorsStageRouting } from "./connectors-page-client";
import { ConnectorResources } from "./resources-lazy";

/** Query parameters that only describe the current factory's connector panel. */
export const CONNECTORS_FACTORY_RESET_PARAMS = ["connector", "slackResult"] as const;

/**
 * Factory → Connectors. Managers map GitHub, Linear and Slack resources to the
 * factory; other members see who manages them and where to link their own Slack account.
 * Every member also sees the factory's Linear stage routing, read-only unless
 * they manage the factory.
 */
export function FactoryConnectorsView({
  factory,
  factorySelection,
  workspaceId,
  workspaceSlug,
}: {
  factory: Pick<FactorySelectionOption, "canManage" | "id" | "name">;
  /** The factory switch's options; it asks before dropping unsaved edits. */
  factorySelection?: FactorySelectorSelection;
  workspaceId: string;
  workspaceSlug: string;
}) {
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelection ? <ConnectorsFactorySwitch {...factorySelection} /> : null}
        actionsRightOnDesktop
        description="GitHub repositories, Linear teams and projects, and Slack channels mapped here start sessions in this factory. Changes apply immediately."
        title="Connectors"
      />
      <div className="space-y-10">
        {factory.canManage ? (
          <section aria-label={`${factory.name} connectors`} className="space-y-4">
            <ConnectorResources
              factoryId={factory.id}
              factoryName={factory.name}
              key={factory.id}
              workspaceId={workspaceId}
              workspaceSlug={workspaceSlug}
            />
            <p className="type-secondary break-words text-muted">
              <Link
                className="font-medium text-accent underline"
                href={workspaceAutomationPreviewPath(workspaceSlug, { factory: factory.id })}
              >
                Manage automations for {factory.name}
              </Link>
            </p>
          </section>
        ) : (
          <EmptyState
            action={
              <ButtonLink className="ui-button" href={workspacePersonalSlackPath(workspaceSlug)}>
                Link your Slack account
              </ButtonLink>
            }
            description={`A factory manager maps GitHub, Linear and Slack resources to ${factory.name}. You can link your own Slack account in Settings.`}
            headingAs="h2"
            illustration="shield-idle"
            title="Factory managers manage connectors"
          />
        )}
        <ContentSection
          description={`Where Linear Rework restarts and which stage lands merged work in ${factory.name}. Changes apply immediately.`}
          headingId={`${FACTORY_LINEAR_STAGE_ROUTING_ANCHOR}-heading`}
          id={FACTORY_LINEAR_STAGE_ROUTING_ANCHOR}
          title="Linear stage routing"
        >
          <div className="ui-sheet min-w-0 space-y-4 p-3 sm:p-4">
            <ConnectorsStageRouting
              factoryId={factory.id}
              factoryName={factory.name}
              key={factory.id}
              workspaceId={workspaceId}
            />
          </div>
        </ContentSection>
      </div>
    </PageContainer>
  );
}
