import { ButtonLink } from "@/components/ui/button";
import { MetadataItem, MetadataList, PageSection } from "@/components/ui/page-shell";
import {
  type RoutingDraftEvidence,
  type RoutingDraftReceipts,
  routingEvidenceCost,
  routingEvidenceCostLabels,
} from "@/lib/model-routing/draft-contracts";
import { workspaceBenchmarkComparisonPath, workspaceBenchmarkSuitePath } from "@/lib/routes";

export function routingDraftEvidenceHrefs({
  evidence,
  factoryId,
  workspaceSlug,
}: {
  evidence: RoutingDraftEvidence;
  factoryId?: string;
  workspaceSlug: string;
}) {
  const { suite, constraints } = evidence;
  const comparisonPath = workspaceBenchmarkComparisonPath(
    workspaceSlug,
    suite.id,
    evidence.experimentId,
    {
      factory: factoryId,
      scorerRevisionId: evidence.scorerRevisionId,
      qualityFloorPercent: constraints.qualityFloorBps / 100,
      minResolvedTrials: constraints.minResolvedTrials,
      routingCandidateKey: evidence.candidateKey,
    },
  );
  return {
    comparison: comparisonPath + "#frontier-configuration-" + evidence.candidateKey,
    suite: workspaceBenchmarkSuitePath(workspaceSlug, suite.id, {
      factory: factoryId,
      revision: suite.revisionId,
    }),
  };
}

export function RoutingDraftEvidencePanel({
  receipts,
  factoryId,
  workspaceSlug,
}: {
  receipts: RoutingDraftReceipts;
  factoryId?: string;
  workspaceSlug: string;
}) {
  if (receipts.length === 0) return null;
  return (
    <PageSection anchorId="routing-draft-evidence" title="Routing draft evidence" className="mb-6">
      <div className="divide-y divide-border">
        {receipts.map((evidence) => (
          <RoutingDraftEvidenceDetails
            evidence={evidence}
            factoryId={factoryId}
            key={evidence.ruleId}
            titled={receipts.length > 1}
            workspaceSlug={workspaceSlug}
          />
        ))}
      </div>
    </PageSection>
  );
}

function RoutingDraftEvidenceDetails({
  evidence,
  factoryId,
  titled,
  workspaceSlug,
}: {
  evidence: RoutingDraftEvidence;
  factoryId?: string;
  titled: boolean;
  workspaceSlug: string;
}) {
  const { suite, constraints } = evidence;
  const hrefs = routingDraftEvidenceHrefs({ evidence, factoryId, workspaceSlug });
  const cost = routingEvidenceCost(evidence);

  return (
    <section
      aria-label={`${evidence.taskClassName} evidence`}
      className="space-y-4 px-4 py-4 sm:px-5"
    >
      {titled ? <h3 className="type-label">{evidence.taskClassName}</h3> : null}
      <p className="type-secondary text-muted">
        {evidence.taskClassName} was proposed using {evidence.scorerName} on the frozen{" "}
        {suite.purpose} suite
        {evidence.isRecommended ? " and met the criteria for recommendation." : "."}
        {evidence.evidenceStageSlug
          ? ` It counts only trials captured from the ${evidence.evidenceStageSlug} stage.`
          : null}
      </p>
      <MetadataList variant="compact">
        {evidence.evidenceStageSlug ? (
          <MetadataItem label="Evidence stage" value={evidence.evidenceStageSlug} />
        ) : null}
        <MetadataItem label="Measured pass rate" value={evidence.qualityPassRateBps / 100 + "%"} />
        <MetadataItem label="Quality floor" value={constraints.qualityFloorBps / 100 + "%"} />
        <MetadataItem label="Resolved trials" value={evidence.resolvedTrials} />
        <MetadataItem label="Minimum resolved trials" value={constraints.minResolvedTrials} />
        <MetadataItem
          label={routingEvidenceCostLabels[cost.provenance]}
          value={"$" + cost.meanCostUsd}
        />
        {constraints.maxMeanCostUsd === null ? null : (
          <MetadataItem label="Mean cost ceiling" value={"$" + constraints.maxMeanCostUsd} />
        )}
        <MetadataItem
          label="p95 wall latency"
          value={
            evidence.p95WallLatencyMs === null ? "Unavailable" : evidence.p95WallLatencyMs + " ms"
          }
        />
        {constraints.maxLatencyMs === null ? null : (
          <MetadataItem label="p95 wall latency ceiling" value={constraints.maxLatencyMs + " ms"} />
        )}
      </MetadataList>
      {cost.provenance === "priced" ? (
        <p className="type-secondary mt-3 text-muted">
          Priced: tokens measured in each trial × the model price pinned when the comparison was
          frozen.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <ButtonLink className="ui-button" href={hrefs.comparison}>
          Open exact comparison configuration
        </ButtonLink>
        <ButtonLink className="ui-button" href={hrefs.suite}>
          Open frozen suite revision
        </ButtonLink>
      </div>
    </section>
  );
}
