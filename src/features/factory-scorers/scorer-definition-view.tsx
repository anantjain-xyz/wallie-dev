import type { ReactNode } from "react";

import { SectionPanel } from "@/components/ui/page-sections";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { inReleaseLabel } from "@/lib/factory-definitions/release-labels";
import type { FactoryScorerDefinition } from "@/lib/factory-scorers/contracts";

import { scorerVerdictRules, type VerdictRuleInput } from "./scorer-verdict-rules";

/**
 * The read-only "Verdict rules" panel: what the scoring fields above resolve to.
 * Goes after a section's sheet, inside the same section.
 */
export function ScorerVerdictRules({ input }: { input: VerdictRuleInput }) {
  return (
    <SectionPanel readOnly tagline="What the fields above resolve to" title="Verdict rules">
      <div className="ui-sheet min-w-0 p-4 sm:p-5">
        <MetadataList>
          {scorerVerdictRules(input).map(({ term, value }) => (
            <MetadataItem key={term} label={term} value={value} />
          ))}
        </MetadataList>
      </div>
    </SectionPanel>
  );
}

/** The `Latest` and `In release` / `Not in release` pills for one revision. */
export function ScorerRevisionPills({
  activationNumber,
  inRelease,
  latest,
  showNotInRelease = true,
}: {
  activationNumber?: number | null;
  inRelease: boolean;
  latest: boolean;
  /** Off in lists, where only the revisions that are Latest or In release carry a pill. */
  showNotInRelease?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {latest ? <Status compact label="Latest" value="not_started" /> : null}
      {inRelease || showNotInRelease ? (
        <Status
          compact
          label={inRelease ? inReleaseLabel(activationNumber) : "Not in release"}
          value={inRelease ? "approved" : "not_started"}
        />
      ) : null}
    </div>
  );
}

/** A saved revision as text: its rubric, then anything passed as children. */
export function ScorerRevisionText({
  children,
  definition,
}: {
  children?: ReactNode;
  definition: FactoryScorerDefinition;
}) {
  return (
    <div className="min-w-0 space-y-3">
      <pre className="max-w-[72ch] font-sans text-sm leading-relaxed whitespace-pre-wrap text-foreground wrap-anywhere">
        {definition.rubric}
      </pre>
      {children}
    </div>
  );
}
