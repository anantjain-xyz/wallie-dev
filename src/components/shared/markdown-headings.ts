/** Headings extracted from canonical, sanitized artifact Markdown. */
export type MarkdownHeading = Readonly<{
  id: string;
  level: 1 | 2 | 3 | 4;
  text: string;
}>;

const HEADING_ID_PREFIX = "artifact-section";

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

/**
 * Emit collision-free, app-namespaced heading IDs. Untrusted Markdown cannot
 * target landmarks like `session-review-decision` because every ID is prefixed,
 * and repeated or symbol-only headings get deterministic `-2`, `-3` suffixes.
 */
export function createHeadingIdFactory(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string) => {
    const slug = slugifyHeading(text);
    const base = slug ? `${HEADING_ID_PREFIX}-${slug}` : HEADING_ID_PREFIX;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  };
}
