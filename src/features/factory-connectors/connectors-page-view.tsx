import Link from "next/link";

import { EmptyState } from "@/components/ui/page-sections";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { FactoryDefinitionSelection } from "@/features/factory-definition/factory-definition-switch";
import { workspaceAutomationPreviewPath, workspacePersonalSlackPath } from "@/lib/routes";

import { FactoryConnectorsPageFrame } from "./connectors-page-frame";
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
  factorySelection?: FactoryDefinitionSelection;
  workspaceId: string;
  workspaceSlug: string;
}) {
  return (
    <FactoryConnectorsPageFrame
      description="GitHub repositories, Linear teams and projects, and Slack channels mapped here start sessions in this factory. Changes apply immediately."
      factoryId={factory.id}
      factoryName={factory.name}
      factorySelection={factorySelection}
      workspaceId={workspaceId}
    >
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
            <Link className="ui-button" href={workspacePersonalSlackPath(workspaceSlug)}>
              Link your Slack account
            </Link>
          }
          description={`A factory manager maps GitHub, Linear and Slack resources to ${factory.name}. You can link your own Slack account in Settings → Personal.`}
          headingAs="h2"
          illustration="shield-idle"
          title="Factory managers manage connectors"
        />
      )}
    </FactoryConnectorsPageFrame>
  );
}
