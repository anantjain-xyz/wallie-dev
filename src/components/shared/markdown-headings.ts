import type { SanitizedMarkdownHtml } from "@/components/shared/markdown-content";

/** A heading read from the rendered, sanitized artifact DOM. */
export type MarkdownHeading = Readonly<{
  id: string;
  level: 1 | 2 | 3 | 4;
  text: string;
}>;

/**
 * Whether sanitized artifact HTML has a heading the outline can list. The
 * server sends only this flag: the outline is derived in the browser, because
 * shipping it would repeat every heading in the document and its Flight data.
 */
export function containsOutlineHeading(html: SanitizedMarkdownHtml): boolean {
  return /<h[1-4][\s>]/u.test(html);
}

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
  const used = new Set<string>();
  return (text: string) => {
    const slug = slugifyHeading(text);
    const base = slug ? `${HEADING_ID_PREFIX}-${slug}` : HEADING_ID_PREFIX;
    // Reserve every emitted ID, not just the base, so a generated `-2` suffix
    // cannot collide with another heading's natural slug.
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  };
}
