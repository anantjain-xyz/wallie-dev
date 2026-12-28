import type { ArtifactReviewThread } from "./types";

/** Add a page or a changed row: known ids keep their position and take the newest value. */
export function mergeRows<T extends { id: string }>(previous: T[], incoming: T[]): T[] {
  return [...new Map([...previous, ...incoming].map((row) => [row.id, row])).values()];
}

/** The artifact text a thread is anchored to. */
export function threadQuote({ anchor }: Pick<ArtifactReviewThread, "anchor">): string {
  return anchor &&
    typeof anchor === "object" &&
    !Array.isArray(anchor) &&
    typeof anchor.quote === "string"
    ? anchor.quote
    : "Artifact text";
}
