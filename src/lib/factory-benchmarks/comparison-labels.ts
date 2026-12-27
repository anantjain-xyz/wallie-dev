import { utcDateTimeSeconds } from "@/lib/utc-format";

/** Named so that "blocked" doesn't read as a failure. */
export const benchmarkReplayPolicyLabels = {
  blocked: "Tool calls blocked",
  recorded_fixtures: "Recorded fixtures",
  isolated_test: "Isolated test",
};

export function benchmarkPublicationTime(timestamp: string) {
  return `${utcDateTimeSeconds.format(new Date(timestamp))} UTC`;
}

export function benchmarkScorerLabel(name: string, revisionNumber: number) {
  return `${name} · Revision ${revisionNumber}`;
}
