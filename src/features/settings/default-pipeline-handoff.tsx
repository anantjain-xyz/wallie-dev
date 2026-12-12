"use client";

import Link from "next/link";

import { EmptyState } from "@/components/ui/page-sections";
import { PipelineReadView } from "@/features/pipeline/pipeline-read-view";
import { DeliveryPolicySection } from "@/features/settings/delivery-policy-section";
import { FactoryPoliciesPointer } from "@/features/settings/factory-policies-pointer";
import { ReviewReadyHoldSection } from "@/features/settings/review-ready-hold-section";
import {
  FactoryDraftReviewHandoff,
  useFactorySettings,
} from "@/features/settings/factory-settings";
import type { SettingsPageData } from "@/features/settings/data";
import { useOmitSettingsOutline } from "@/features/settings/settings-outline";
import { Section } from "@/features/settings/settings-ui";

export function DefaultPipelineHandoff({
  canManage,
  editorHref,
  factoryName,
  pipeline,
  workspaceMembers,
}: Pick<SettingsPageData, "canManage" | "pipeline" | "workspaceMembers"> & {
  editorHref?: string;
  factoryName?: string;
}) {
  const factory = useFactorySettings();
  const published =
    factory?.snapshot?.published && !factory.snapshot.draft ? factory.snapshot.pipeline : null;
  const readPipeline = published ?? (factory?.phase === "legacy" ? pipeline : null);
  const summaryStages = factory?.snapshot?.published
    ? factory.snapshot.publishedStages
    : readPipeline?.stages;

  return (
    <Section
      anchorId="pipeline"
      disclosure={{ summary: summaryStages?.map(({ name }) => name).join(", ") || undefined }}
      tagline={
        canManage
          ? `Edit, test and publish the pipeline for ${factoryName ?? "the default factory"} in Factory.`
          : undefined
      }
      title="Pipeline"
    >
      {canManage ? (
        editorHref ? (
          <Link className="ui-button" href={`${editorHref}#definition-field-stages`}>
            Open Default pipeline
          </Link>
        ) : (
          <p className="type-secondary text-muted">
            The default factory is unavailable. Contact Wallie support to restore it.
          </p>
        )
      ) : factory?.phase === "loading" ? (
        <p className="type-secondary text-muted" role="status">
          Loading pipeline…
        </p>
      ) : factory?.phase === "error" || (factory?.phase === "ready" && !published) ? (
        <p className="type-secondary text-muted">
          Couldn’t load the published pipeline. Refresh to try again.
        </p>
      ) : !readPipeline ? (
        <EmptyState
          density="compact"
          description="Ask a workspace owner or admin to publish a pipeline for the default factory."
          illustration="blueprint"
          title="No default pipeline"
        />
      ) : readPipeline.stages.length === 0 && !readPipeline.archivedStages?.length ? (
        <EmptyState
          density="compact"
          description={`${readPipeline.name} has no active stages yet.`}
          illustration="blueprint"
          title="No active stages"
        />
      ) : (
        <div className="space-y-3">
          {readPipeline ? (
            <p className="type-secondary text-muted">
              {published ? "Published pipeline" : "Live workspace pipeline"} · Read only
            </p>
          ) : null}
          <PipelineReadView members={workspaceMembers} pipeline={readPipeline} />
        </div>
      )}
    </Section>
  );
}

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
