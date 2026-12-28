export type ReviewSessionReadOnlyReason = "archived" | "approved" | "historical_review";
export type ReviewReadOnlyReason =
  | ReviewSessionReadOnlyReason
  | "unauthorized"
  | "loading"
  | "unavailable";

export function sessionReviewReadOnlyReason({
  archivedAt,
  phaseStatus,
}: {
  archivedAt: string | null | undefined;
  phaseStatus: string;
}): ReviewSessionReadOnlyReason | null {
  // Final approval also sets archivedAt, so check for completion first.
  if (phaseStatus === "approved") return "approved";
  return archivedAt ? "archived" : null;
}

export function reviewReadOnlyMessage(reason: ReviewReadOnlyReason): string {
  switch (reason) {
    case "archived":
      return "Comments are read-only in this archived session.";
    case "approved":
      return "Comments are read-only in this completed session.";
    case "historical_review":
      return "Comments are read-only in this linked review.";
    case "unauthorized":
      return "You don’t have permission to comment.";
    case "loading":
      return "Checking comment permissions…";
    case "unavailable":
      return "Couldn’t check whether you can comment.";
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
