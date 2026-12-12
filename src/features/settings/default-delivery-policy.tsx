"use client";

import { DeliveryPolicySection } from "@/features/settings/delivery-policy-section";
import { MergeOnApprovalSection } from "@/features/settings/merge-on-approval-section-lazy";
import { ReviewReadyHoldSection } from "@/features/settings/review-ready-hold-section";
import { useFactorySettings } from "@/features/settings/factory-settings";
import { useOmitSettingsOutline } from "@/features/settings/settings-outline";
import { Section } from "@/features/settings/settings-ui";

/**
 * The workspace-wide delivery policy, review-ready hold and merge-on-approval setting of a workspace whose default
 * factory has no definition yet, in Workspace → Integrations. Factory → Policies has no
 * editor for that case and links here ("Open workspace policies"). Once the factory has a
 * definition, its delivery policy is edited on Factory → Policies and this renders nothing.
 */
export function DefaultDeliveryPolicy({
  canManage,
  livePipelineId,
  workspaceId,
}: {
  canManage: boolean;
  livePipelineId?: string;
  workspaceId: string;
}) {
  const factory = useFactorySettings();
  const phase = factory?.phase;
  const legacy = !factory || phase === "legacy";
  // Drop the section from the outline once the factory settings show it won't render.
  useOmitSettingsOutline(
    phase !== "loading" && (!legacy || !livePipelineId) ? ["delivery-policy"] : [],
  );
  if (!legacy || !livePipelineId) return null;
  return (
    <Section anchorId="delivery-policy" disclosure={{}} title="Delivery policy">
      <div className="space-y-4">
        <DeliveryPolicySection
          canManage={canManage}
          pipelineId={livePipelineId}
          workspaceId={workspaceId}
        />
        <ReviewReadyHoldSection
          canManage={canManage}
          pipelineId={livePipelineId}
          workspaceId={workspaceId}
        />
        <MergeOnApprovalSection
          canManage={canManage}
          pipelineId={livePipelineId}
          workspaceId={workspaceId}
        />
      </div>
    </Section>
  );
}
