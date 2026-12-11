import { evaluateBrowserRequirement, type BrowserVerificationEvidence } from "./browser-contract";
import type { ValidationEvidenceRecord } from "./contracts";

/**
 * Required screenshots are retained as visual proofs, not text report keys, so
 * receipts never list them. The frozen plan names them per command instead.
 */
export type RetainedVisualProofs = {
  /** Command key to the `${command}/${report}` keys its frozen plan marks required. */
  requiredKeys: ReadonlyMap<string, readonly string[]>;
  /** Required proofs whose retained bytes were verified for this run. */
  accessibleKeys: ReadonlySet<string>;
};

export const NO_RETAINED_VISUAL_PROOFS: RetainedVisualProofs = {
  requiredKeys: new Map(),
  accessibleKeys: new Set(),
};

/** Validation-only receipt check. PR readiness also needs GitHub and review inputs (OP-508). */
export function evaluateValidationEvidence(input: {
  requiredKeys: string[];
  commitSha: string;
  treeSha: string;
  records: ValidationEvidenceRecord[];
  accessibleAssetKeys: ReadonlySet<string>;
  visualProofs: RetainedVisualProofs;
  browserEvidence?: BrowserVerificationEvidence | null;
}) {
  return input.requiredKeys.map((key) => {
    const browser = evaluateBrowserRequirement(key, input.browserEvidence);
    if (browser) return { key, status: browser };
    const matches = input.records.filter((record) => record.key === key);
    const record = matches.length === 1 ? matches[0] : undefined;
    if (!record) return { key, status: "missing" as const };
    if (
      record.commitSha !== input.commitSha ||
      record.treeSha !== input.treeSha ||
      record.finalCommitSha !== input.commitSha ||
      record.finalTreeSha !== input.treeSha ||
      record.status === "stale"
    )
      return { key, status: "stale" as const };
    if (record.provenance !== "harness" || record.exitCode !== 0 || record.status !== "passed")
      return { key, status: "failed" as const };
    if (
      record.missingRequiredReports.length ||
      record.reportKeys.some((asset) => !input.accessibleAssetKeys.has(asset)) ||
      (input.visualProofs.requiredKeys.get(record.key) ?? []).some(
        (proof) => !input.visualProofs.accessibleKeys.has(proof),
      )
    )
      return { key, status: "unavailable" as const };
    return { key, status: "passed" as const };
  });
}
