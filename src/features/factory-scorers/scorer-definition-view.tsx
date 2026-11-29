import type { ReactNode } from "react";

import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { scorerEvidenceLabels } from "@/features/factory-scorers/scorer-evidence-labels";
import type { FactoryScorerDefinition } from "@/lib/factory-scorers/contracts";

export function ScorerDefinitionView({
  definition,
  history,
  children,
}: {
  definition: FactoryScorerDefinition;
  history: ReactNode;
  children: ReactNode;
}) {
  const { rubric, scoring, requiredEvidence } = definition;
  const higherIsBetter = scoring.kind === "numeric" && scoring.direction === "higher_is_better";
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,0.5fr)]">
      <div className="ui-sheet min-w-0 space-y-3 p-4 sm:p-5">
        <h3 className="type-section-title text-foreground">Rubric</h3>
        <pre className="max-w-[65ch] font-sans text-sm leading-relaxed whitespace-pre-wrap text-foreground wrap-anywhere">
          {rubric}
        </pre>
        {children}
      </div>
      <div className="min-w-0 space-y-5">
        <section className="ui-sheet min-w-0 space-y-2 p-4" aria-labelledby="scoring-rules">
          <h3 className="font-medium text-foreground" id="scoring-rules">
            Scoring rules
          </h3>
          <MetadataList className="sm:grid-cols-1">
            <MetadataItem
              label="Required evidence"
              value={requiredEvidence.map((kind) => scorerEvidenceLabels[kind]).join(", ")}
            />
            <MetadataItem
              label="Score scale"
              value={scoring.kind === "boolean" ? "Boolean" : "Numeric"}
            />
            {scoring.kind === "boolean" ? (
              <MetadataItem label="Passing value" value={scoring.passValue ? "True" : "False"} />
            ) : (
              <>
                <MetadataItem label="Score range" value={`${scoring.min} to ${scoring.max}`} />
                <MetadataItem
                  label="Pass threshold"
                  value={`${higherIsBetter ? "At least" : "At most"} ${scoring.passThreshold}`}
                />
                <MetadataItem
                  label="Fail threshold"
                  value={`${higherIsBetter ? "At most" : "At least"} ${scoring.failThreshold}`}
                />
              </>
            )}
          </MetadataList>
        </section>
        {history}
      </div>
    </div>
  );
}
