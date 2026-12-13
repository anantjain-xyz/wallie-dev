"use client";

import dynamic from "next/dynamic";

import { MergeOnApprovalSection } from "@/features/settings/merge-on-approval-section-lazy";
import { useFactorySettings } from "@/features/settings/factory-settings";
import { useOmitSettingsOutline } from "@/features/settings/settings-outline";
import { Section } from "@/features/settings/settings-ui";

// Rendered only after the factory settings load on the client and show a legacy pipeline, so
// their forms and contracts stay out of the Workspace and Settings pages' first-load JavaScript.
const DeliveryPolicySection = dynamic(
  () =>
    import("@/features/settings/delivery-policy-section").then(
      (module) => module.DeliveryPolicySection,
    ),
  { loading: () => <PolicyLoading label="delivery policy" /> },
);
const ReviewReadyHoldSection = dynamic(
  () =>
    import("@/features/settings/review-ready-hold-section").then(
      (module) => module.ReviewReadyHoldSection,
    ),
  { loading: () => <PolicyLoading label="review-ready setting" /> },
);

function PolicyLoading({ label }: { label: string }) {
  return (
    <p aria-busy="true" className="text-sm text-muted" role="status">
      Loading {label}…
    </p>
  );
}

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
