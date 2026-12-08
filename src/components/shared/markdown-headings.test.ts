import { describe, expect, it } from "vitest";

import { renderMarkdown } from "@/components/shared/markdown-content.server";
import {
  containsOutlineHeading,
  createHeadingIdFactory,
} from "@/components/shared/markdown-headings";

function ids(...headings: string[]): string[] {
  const nextId = createHeadingIdFactory();
  return headings.map((heading) => nextId(heading));
}

describe("createHeadingIdFactory", () => {
  it("namespaces IDs and dedupes repeats in document order", () => {
    expect(ids("Intro", "Setup", "Setup", "Deep")).toEqual([
      "artifact-section-intro",
      "artifact-section-setup",
      "artifact-section-setup-2",
      "artifact-section-deep",
    ]);
  });

  it("reserves generated suffixes so they cannot collide with natural slugs", () => {
    expect(ids("Setup", "Setup", "Setup 2")).toEqual([
      "artifact-section-setup",
      "artifact-section-setup-2",
      "artifact-section-setup-2-2",
    ]);
  });

  it("normalizes punctuation and keeps non-ASCII heading text", () => {
    expect(ids("Use npm test & café")).toEqual(["artifact-section-use-npm-test-café"]);
  });

  it("gives symbol-only headings a deterministic fallback ID", () => {
    expect(ids("!!!", "???")).toEqual(["artifact-section", "artifact-section-2"]);
  });

  it("cannot collide with application landmark IDs", () => {
    expect(ids("session-review-decision")).toEqual(["artifact-section-session-review-decision"]);
  });
});

describe("containsOutlineHeading", () => {
  it.each(["# One", "## Two", "### Three", "#### Four", "Intro\n\n### Later, with `code`"])(
    "finds a heading in %j",
    (markdown) => {
      expect(containsOutlineHeading(renderMarkdown(markdown, true).bodyHtml)).toBe(true);
    },
  );

  it.each(["Plain paragraph", "##### Five", "```html\n<h2>Sample</h2>\n```", "Inline `<h1>` text"])(
    "finds none in %j",
    (markdown) => {
      expect(containsOutlineHeading(renderMarkdown(markdown, true).bodyHtml)).toBe(false);
    },
  );

  it("leaves the outline out of the server HTML", () => {
    const { bodyHtml } = renderMarkdown("# Intro\n\n## Setup", true);

    expect(bodyHtml).not.toContain("artifact-section");
    expect(bodyHtml).not.toContain(" id=");
  });
});
