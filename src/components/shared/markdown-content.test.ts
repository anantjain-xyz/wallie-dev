import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  mayContainEvidenceLinks,
  renderConversationMarkdown,
  renderMarkdown,
  renderMarkdownToHtml,
} from "@/components/shared/markdown-content.server";

function render(markdown: string): string {
  return renderMarkdownToHtml(markdown);
}

describe("renderMarkdownToHtml", () => {
  it("renders markdown structure as real typography", () => {
    const html = render("# Review\n\nPR #12 reviewed.\n\n- one\n- two");
    expect(html).toContain("<h1");
    expect(html).toContain('class="artifact-content"');
    expect(html).toContain('class="artifact-heading-1"');
    expect(html).toContain("Review");
    expect(html).toContain("<ul");
    expect(html).toContain("<li");
    // The literal heading marker must not survive in the output.
    expect(html).not.toContain("# Review");
  });

  it("renders fenced code blocks and inline code", () => {
    const html = render("Use `npm test`.\n\n```\nconst x = 1;\n```");
    expect(html).toContain("<pre");
    expect(html).toContain("<code");
    expect(html).toContain("const x = 1;");
    expect(html).toContain("artifact-inline-code");
    expect(html).toContain("artifact-pre");
    expect(html).toContain("artifact-code-block");
    expect(html).toContain('aria-label="Code block"');
    expect(html).toContain('role="group"');
    expect(html).not.toContain('role="region"');
    expect(html).toContain('tabindex="0"');
  });

  it("keeps multiple code blocks focusable without duplicate region landmarks", () => {
    const html = render("```ts\nconst one = 1;\n```\n\n```ts\nconst two = 2;\n```");

    expect(html.match(/aria-label="Code block"/gu)).toHaveLength(2);
    expect(html.match(/role="group"/gu)).toHaveLength(2);
    expect(html.match(/tabindex="0"/gu)).toHaveLength(2);
    expect(html).not.toContain('role="region"');
  });

  it("uses materially distinct semantic classes for artifact heading levels", () => {
    const html = render("# One\n\n## Two\n\n### Three\n\n#### Four");
    expect(html).toContain('class="artifact-heading-1"');
    expect(html).toContain('class="artifact-heading-2"');
    expect(html).toContain('class="artifact-heading-3"');
    expect(html).toContain('class="artifact-heading-4"');
  });

  it("renders GFM tables and task lists", () => {
    const html = render("| A | B |\n| - | - |\n| x | y |\n\n- [x] shipped\n- [ ] pending");
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain('aria-label="Table"');
    expect(html).toContain('role="region"');
    expect(html).toContain("artifact-table-scroll");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("shipped");
  });

  it("renders links as external anchors", () => {
    const html = render("[docs](https://example.com)");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("noopener");
  });

  it("does not emit raw HTML embedded in untrusted markdown", () => {
    const html = render('Hello <script>alert(1)</script> <img src=x onerror="alert(2)">');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
  });

  it("strips dangerous URL schemes from links", () => {
    const html = render("[click](javascript:alert(1))");
    expect(html).not.toContain("javascript:alert");
  });

  it("does not allow encoded dangerous URLs or HTML event handlers", () => {
    const html = render(
      '[click](jav&#x61;script:alert(1)) <a href="https://safe.example" onclick="alert(2)">safe</a>',
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onclick");
  });

  it("renders images as click-only links so untrusted markdown can't auto-fetch remote URLs", () => {
    const html = render("![alt text](https://attacker.example/track.png)");
    // No auto-loading <img> and no resource-fetching preload hint.
    expect(html).not.toContain("<img");
    expect(html).not.toContain('rel="preload"');
    // The URL is preserved as an explicit external anchor the reviewer can choose to open.
    expect(html).toContain('href="https://attacker.example/track.png"');
    expect(html).toContain("alt text");
  });
});

describe("artifact heading IDs", () => {
  it("extracts h1-h4 in document order with namespaced IDs and dedupes repeats", () => {
    const { headings, html } = renderMarkdown(
      "# Intro\n\n## Setup\n\n## Setup\n\n### Deep\n\n#### Deeper",
    );

    expect(headings).toEqual([
      { id: "artifact-section-intro", level: 1, text: "Intro" },
      { id: "artifact-section-setup", level: 2, text: "Setup" },
      { id: "artifact-section-setup-2", level: 2, text: "Setup" },
      { id: "artifact-section-deep", level: 3, text: "Deep" },
      { id: "artifact-section-deeper", level: 4, text: "Deeper" },
    ]);
    expect(html).toContain('id="artifact-section-intro"');
    expect(html).toContain('id="artifact-section-setup-2"');
  });

  it("reserves generated suffixes so they cannot collide with natural slugs", () => {
    const { headings } = renderMarkdown("## Setup\n\n## Setup\n\n## Setup 2");

    expect(headings.map((heading) => heading.id)).toEqual([
      "artifact-section-setup",
      "artifact-section-setup-2",
      "artifact-section-setup-2-2",
    ]);
  });

  it("normalizes inline formatting and non-ASCII heading text", () => {
    const { headings } = renderMarkdown("## Use `npm test` & café");

    expect(headings).toEqual([
      { id: "artifact-section-use-npm-test-café", level: 2, text: "Use npm test & café" },
    ]);
  });

  it("gives symbol-only headings a deterministic fallback ID", () => {
    const { headings, html } = renderMarkdown("## !!!\n\n### ???");

    expect(headings.map((heading) => heading.id)).toEqual([
      "artifact-section",
      "artifact-section-2",
    ]);
    expect(html).toContain('id="artifact-section"');
    expect(html).toContain('id="artifact-section-2"');
  });

  it("cannot collide with application landmark IDs", () => {
    const { headings, html } = renderMarkdown("# session-review-decision");

    expect(headings[0]?.id).toBe("artifact-section-session-review-decision");
    expect(html).toContain('id="artifact-section-session-review-decision"');
    expect(html).not.toContain('id="session-review-decision"');
  });

  it("skips empty headings while preserving source positions", () => {
    const { headings, html } = renderMarkdown("## Review report", true);

    expect(headings).toEqual([
      { id: "artifact-section-review-report", level: 2, text: "Review report" },
    ]);
    expect(html).toContain('data-review-text-start="3"');
    expect(html).toContain('data-review-text-end="16"');
  });

  it("keeps conversation Markdown free of heading IDs", () => {
    const html = renderConversationMarkdown("# Heading\n\nBody");

    expect(html).not.toContain("artifact-section");
    expect(html).not.toContain("id=");
  });
});

describe("artifact evidence links", () => {
  it.each([
    "/vercel/sandbox/docs/evidence/comments-toggle-pr-description.md",
    "https://www.wallie.dev/vercel/sandbox/docs/evidence/comments-toggle-pr-description.md",
    "//wallie.dev/vercel/sandbox/docs/evidence/comments-toggle-pr-description.md",
    "https://wallie.dev/%2Ftmp/evidence.md",
    "https://wallie.dev//vercel/sandbox/docs/evidence.md",
    "https://wallie.dev//vercel//sandbox/docs/evidence.md",
    "./vercel/sandbox/review.md",
    "../../vercel/sandbox/review.md",
    "/other/../vercel/sandbox/review.md",
    "/vercel%252Fsandbox/review.md",
    "/vercel/sandbox%2Freview.md",
    "/tmp/review.md",
    "/home/agent/review.md",
    "/Users/agent/review.md",
    "/workspace/review.md",
    "/mnt/data/review.md",
    "file:///vercel/sandbox/review.md",
    "sandbox:/mnt/data/review.md",
    "C:/sandbox/review.md",
  ])("shows unavailable evidence instead of a website link for %s", (destination) => {
    const html = render(`[PR description and evidence](${destination})`);

    expect(html).toContain("PR description and evidence (Evidence unavailable)");
    expect(html).toContain("Temporary sandbox files cannot be opened after the run.");
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toContain("<a");
    expect(html).not.toContain("href=");
  });

  it.each([
    "https://example.com/vercel/sandbox/review.md",
    "https://example.com//vercel/sandbox/review.md",
    "https://example.com/%2Ftmp/evidence.md",
    "https://github.com/owner/repository/blob/abc123/docs/review.md",
    "docs/evidence/review.md",
    "./docs/review.md",
    "../docs/review.md",
    "home/review.md",
    "/docs/review.md",
    "#validation",
    "mailto:reviewer@example.com",
  ])("preserves safe external, repository, anchor, and document links: %s", (destination) => {
    const html = render(`[Review](${destination})`);

    expect(html).toContain(`href="${destination}"`);
    expect(html).not.toContain("Evidence unavailable");
  });

  it.each([
    "wallie-evidence:checks/report",
    "WALLIE-EVIDENCE:checks/report",
    "wallie%2Devidence:checks/report",
    "wallie&#x2D;evidence:checks/report",
  ])(
    "resolves a durable evidence identity only through the supplied artifact mapping: %s",
    (alias) => {
      const destination =
        "/api/sessions/session-id/validation-evidence/assets/asset-id?artifactId=artifact-id";
      const html = renderMarkdownToHtml(
        `[Review report](${alias})`,
        false,
        new Map([["wallie-evidence:checks/report", destination]]),
      );

      expect(html).toContain(`href="${destination}"`);
      expect(html).toContain("Review report");
      expect(html).not.toContain("Evidence unavailable");
      expect(html).not.toContain("wallie-evidence:");
    },
  );

  it("shows unavailable evidence when no retained identity matches", () => {
    const html = renderMarkdownToHtml(
      "[Review report](wallie-evidence:checks/report)",
      false,
      new Map([["wallie-evidence:other/report", "/api/sessions/other/assets/other"]]),
    );

    expect(html).toContain("Review report (Evidence unavailable)");
    expect(html).not.toContain("<a");
    expect(html).not.toContain("/api/sessions/other");
  });

  it("keeps local images unavailable and durable images click-only", () => {
    const destination =
      "/api/sessions/session-id/validation-evidence/assets/asset-id?artifactId=artifact-id";
    const html = renderMarkdownToHtml(
      "![Legacy screenshot](/vercel/sandbox/screen.png)\n\n![Retained screenshot](wallie-evidence:checks/screen)",
      false,
      new Map([["wallie-evidence:checks/screen", destination]]),
    );

    expect(html).toContain("🖼 Legacy screenshot (Evidence unavailable)");
    expect(html).toContain(`href="${destination}"`);
    expect(html).toContain("🖼 Retained screenshot");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("/vercel/sandbox");
    expect(html).not.toContain("preload");
  });

  it("sanitizes resolved destinations and preserves source coordinates on the original label", () => {
    const html = renderMarkdownToHtml(
      "[Review report](wallie-evidence:checks/report)",
      true,
      new Map([["wallie-evidence:checks/report", "javascript:alert(1)"]]),
    );

    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("href=");
    expect(html).toContain('data-review-text-start="1"');
    expect(html).toContain('data-review-text-end="14"');
    expect(html).toContain("Review report");
  });
});

describe("mayContainEvidenceLinks", () => {
  it.each([
    "[Review report](wallie-evidence:checks/report)",
    "[Review report](WALLIE-EVIDENCE:checks/report)",
    "[Review report](wallie%2Devidence:checks/report)",
    "[Review report](wallie&#x2D;evidence:checks/report)",
  ])("does not skip a scheme the renderer resolves: %s", (markdown) => {
    expect(mayContainEvidenceLinks(markdown)).toBe(true);
  });

  it.each(["A plain artifact", "[Docs](https://example.com/docs)", "[Local](../docs/review.md)"])(
    "skips evidence loading for ordinary Markdown: %s",
    (markdown) => {
      expect(mayContainEvidenceLinks(markdown)).toBe(false);
    },
  );
});

describe("renderConversationMarkdown", () => {
  it("renders image descriptions without their remote URLs and keeps explicit links", () => {
    const html = renderConversationMarkdown(
      "![Release graph](https://tracker.example/pixel.png) [Release notes](https://example.com/notes)",
    );

    expect(html).toContain("Release graph");
    expect(html).toContain('href="https://example.com/notes"');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("tracker.example");
  });
});

describe("artifact table styles", () => {
  const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

  it("lets wide tables scroll instead of collapsing inline code to a character per line", () => {
    expect(stylesheet).toMatch(/\.artifact-table-scroll :is\(th, td\) \{\s*min-width: 7rem;/);
    expect(stylesheet).toMatch(
      /\.artifact-table-scroll \.artifact-inline-code \{\s*overflow-wrap: normal;\s*white-space: nowrap;/,
    );
    // Prose and code blocks outside tables keep wrapping and local scrolling.
    expect(stylesheet).toMatch(/\.artifact-inline-code \{[^}]*overflow-wrap: anywhere;/);
    expect(stylesheet).toMatch(/\.artifact-pre \{[^}]*overflow-x: auto;/);
  });

  it("fades only the scrolled-away edge, driven by the table's own scroll position", () => {
    expect(stylesheet).toContain("animation-timeline: scroll(self inline);");
    expect(stylesheet).toContain("@keyframes artifact-table-scroll-fade");
    expect(stylesheet).toMatch(/@property --artifact-table-fade-end \{[^}]*initial-value: 0px;/);
  });

  it("clears the sticky shell header when jumping to a heading", () => {
    expect(stylesheet).toMatch(
      /\.artifact-heading-1,\s*\.artifact-heading-2,\s*\.artifact-heading-3,\s*\.artifact-heading-4 \{[^}]*scroll-margin-block-start: calc\(var\(--shell-scroll-padding\) \+ 1rem\);/,
    );
  });
});
