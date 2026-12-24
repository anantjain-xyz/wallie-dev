import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { Verdict } from "@/components/insights/verdict";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";

import type { AnalyticsQuery } from "./analytics-query";
import {
  analyticsVerdict,
  outcomeTiles,
  periodDays,
  type Periods,
  type VerdictLinks,
} from "./analytics-model";

const actionClass =
  "ui-button ui-button-primary inline-flex h-9 shrink-0 items-center whitespace-nowrap px-3 text-[13px]";

/** The page's answer: one sentence with the number in it and at most one action. */
export function AnalyticsVerdict({
  periods,
  query,
  links,
}: {
  periods: Periods;
  query: AnalyticsQuery;
  links: VerdictLinks;
}) {
  const verdict = analyticsVerdict(periods, query, links);
  return (
    <Verdict
      action={
        verdict.action ? (
          <ButtonLink className={actionClass} href={verdict.action.href} prefetch={false}>
            {verdict.action.label}
          </ButtonLink>
        ) : undefined
      }
      className="mb-8"
      detail={verdict.detail}
      headline={verdict.headline}
      tone={verdict.tone}
    />
  );
}

/** Five outcome numbers; each links to the section that explains it. */
export function AnalyticsOutcomes({ periods, query }: { periods: Periods; query: AnalyticsQuery }) {
  const tiles = outcomeTiles(periods, query);
  const days = periodDays(query);
  return (
    <ContentSection
      description={
        periods.comparison
          ? `This period against the ${days} ${days === 1 ? "day" : "days"} before it. Each number links to its section.`
          : "This period. Each number links to its section."
      }
      headingId="overview-analytics"
      id="outcomes"
      title="Outcomes"
    >
      <div className="ui-sheet min-w-0 overflow-hidden">
        <StatTiles label="Outcomes, this period">
          {tiles.map((tile) => (
            <StatTile
              badge={tile.badge}
              delta={tile.delta}
              href={tile.href}
              key={tile.key}
              label={tile.label}
              note={tile.note}
              unavailableLabel={tile.unavailableLabel}
              unit={tile.unit}
              value={tile.value}
            />
          ))}
        </StatTiles>
      </div>
    </ContentSection>
  );
}
