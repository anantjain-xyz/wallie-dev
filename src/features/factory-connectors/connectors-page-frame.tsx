"use client";

import dynamic from "next/dynamic";
import { useId, useState, type ReactNode } from "react";

import { ContentSection } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { useFactoryPageLeaveGuard } from "@/features/factories/use-factory-page-leave-guard";
import {
  FactoryDefinitionSwitch,
  type FactoryDefinitionSelection,
} from "@/features/factory-definition/factory-definition-switch";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { FACTORY_LINEAR_STAGE_ROUTING_ANCHOR } from "@/lib/routes";

// Loaded on demand so the stage routing form stays out of the page's first-load JavaScript.
const FactoryLinearStageRouting = dynamic(
  () =>
    import("@/features/settings/factory-linear-stage-routing").then(
      (module) => module.FactoryLinearStageRouting,
    ),
  {
    loading: () => (
      <p aria-busy="true" className="text-xs text-muted" role="status">
        Loading stage routing…
      </p>
    ),
  },
);

/**
 * Client frame of Factory → Connectors: the header with a factory switch that
 * asks before dropping unsaved edits, the page's connector content, and this
 * factory's Linear stage routing. Stage routing is visible to every member who
 * can open the page; its API decides who may save it (factory managers), the
 * same as in Settings. Unsaved routing edits take part in one page-level leave
 * guard: reload, in-page links, sidebar, factory switch and Back/Forward.
 */
export function FactoryConnectorsPageFrame({
  children,
  description,
  factoryId,
  factoryName,
  factorySelection,
  workspaceId,
}: {
  children: ReactNode;
  description: string;
  factoryId: string;
  factoryName: string;
  factorySelection?: FactoryDefinitionSelection;
  workspaceId: string;
}) {
  const headingId = useId();
  const [routingDirty, setRoutingDirty] = useState(false);
  const { dialog, historyNotice } = useFactoryPageLeaveGuard(routingDirty, factoryId, {
    description: "Leaving this page will discard your unsaved stage routing edits.",
  });

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={
          factorySelection ? (
            <FactoryDefinitionSwitch
              dirty={routingDirty}
              disabled={false}
              onDiscard={() => undefined}
              selection={factorySelection}
            />
          ) : null
        }
        actionsRightOnDesktop
        description={description}
        title="Connectors"
      />
      <div className="space-y-10">
        {children}
        <ContentSection
          description={`Where Linear Rework restarts and which stage lands merged work in ${factoryName}. Changes apply immediately.`}
          headingId={headingId}
          id={FACTORY_LINEAR_STAGE_ROUTING_ANCHOR}
          title="Linear stage routing"
        >
          <div className="ui-sheet min-w-0 space-y-4 p-3 sm:p-4">
            <FactoryLinearStageRouting
              factoryId={factoryId}
              factoryName={factoryName}
              key={factoryId}
              onDirtyChange={setRoutingDirty}
              workspaceId={workspaceId}
            />
            {historyNotice ? (
              <InlineActionMessage message={{ kind: "error", text: historyNotice }} />
            ) : null}
          </div>
        </ContentSection>
      </div>
      {dialog}
    </PageContainer>
  );
}
