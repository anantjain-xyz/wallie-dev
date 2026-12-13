// `pnpm check:model-catalog`: fail once any model in the agent model catalog
// has gone unreviewed for more than AGENT_MODEL_REVIEW_MAX_AGE_DAYS. It reads
// the real clock, so it runs on a weekly schedule
// (.github/workflows/model-catalog-review.yml) instead of in the required test
// suite, where a date alone would block unrelated changes and hotfixes.
import {
  AGENT_MODEL_REVIEW_MAX_AGE_DAYS,
  agentModelCatalogReviewIssues,
} from "../src/lib/agent-config/model-catalog";

const issues = agentModelCatalogReviewIssues(new Date());

if (issues.length === 0) {
  console.log(
    `Agent model catalog: every entry was reviewed in the last ${AGENT_MODEL_REVIEW_MAX_AGE_DAYS} days.`,
  );
} else {
  console.error("Agent model catalog needs a review:");
  for (const { ageDays, id, provider, reason, reviewedOn } of issues) {
    console.error(`- ${provider} ${id}: ${reason} (reviewedOn ${reviewedOn}, ${ageDays} days old)`);
  }
  console.error(
    "Re-check these ids against the provider catalogs (for example https://openrouter.ai/api/v1/models), " +
      "update stale ones, and bump AGENT_MODEL_REVIEWED_ON in src/lib/agent-config/model-recommendations.ts.",
  );
  process.exitCode = 1;
}
