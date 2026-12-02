/**
 * The words for what is live. A release is named by its activation number;
 * a revision a release uses is "In release". Use these instead of writing the
 * strings by hand so every Factory tab says the same thing.
 */

/** `Release #4`. */
export function releaseLabel(activationNumber: number) {
  return `Release #${activationNumber}`;
}

/** `In release #4`, or `In release` when the activation number is not known. */
export function inReleaseLabel(activationNumber?: number | null) {
  return activationNumber == null ? "In release" : `In release #${activationNumber}`;
}

/**
 * The button that sends a revision to Runtime & Releases to be pinned:
 * `Pin revision 3 in Runtime & Releases` on the item's own page, `Pin revision 3` on a row.
 */
export function pinRevisionLabel(revisionNumber: number, placement: "page" | "row") {
  return placement === "page"
    ? `Pin revision ${revisionNumber} in Runtime & Releases`
    : `Pin revision ${revisionNumber}`;
}
