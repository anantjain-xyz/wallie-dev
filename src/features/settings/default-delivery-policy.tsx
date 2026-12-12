"use client";

import { DeliveryPolicySection } from "@/features/settings/delivery-policy-section";
import { FactoryPoliciesPointer } from "@/features/settings/factory-policies-pointer";
import { ReviewReadyHoldSection } from "@/features/settings/review-ready-hold-section";
import {
  FactoryDraftReviewHandoff,
  useFactorySettings,
} from "@/features/settings/factory-settings";
import { useOmitSettingsOutline } from "@/features/settings/settings-outline";
import { Section } from "@/features/settings/settings-ui";

/**
 * The default factory's delivery policy and review-ready hold, shown in Workspace →
 * Integrations until it moves under Factory. A workspace without a factory definition edits
 * its workspace-wide delivery policy here.
 */
export function DefaultDeliveryPolicy({
  canManage,
  defaultFactoryId,
  defaultFactoryName,
  livePipelineId,
  workspaceId,
  workspaceSlug,
}: {
  canManage: boolean;
  defaultFactoryId?: string;
  defaultFactoryName?: string;
  livePipelineId?: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const factory = useFactorySettings();
  const pipelineId = factory?.snapshot?.pipeline.id ?? livePipelineId;
  // Without a published factory pipeline or a live workspace pipeline there is nothing to
  // configure; once the factory settings have loaded, drop the section from the outline too.
  useOmitSettingsOutline(!pipelineId && factory?.phase !== "loading" ? ["delivery-policy"] : []);
  if (!pipelineId) return null;
  return (
    <Section anchorId="delivery-policy" disclosure={{}} title="Delivery policy">
      <div className="space-y-4">
        <FactoryPoliciesPointer
          defaultFactoryId={defaultFactoryId}
          factoryName={defaultFactoryName}
          workspaceSlug={workspaceSlug}
        />
        <DeliveryPolicySection
          canManage={canManage}
          pipelineId={pipelineId}
          workspaceId={workspaceId}
        />
        <ReviewReadyHoldSection
          canManage={canManage}
          pipelineId={pipelineId}
          workspaceId={workspaceId}
        />
        <FactoryDraftReviewHandoff
          defaultFactoryId={defaultFactoryId}
          workspaceSlug={workspaceSlug}
        />
      </div>
    </Section>
  );
}
