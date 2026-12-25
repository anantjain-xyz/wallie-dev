// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  renderConversationMarkdown,
  renderMarkdownToHtml as render,
} from "@/components/shared/markdown-content.server";

describe("footnotes", () => {
  const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
  const target = (page: Document, link: Element) =>
    page.getElementById(link.getAttribute("href")!.slice(1));

  it("links each reference to its note and back within the page", () => {
    const page = parse(
      render("Capped[^1] and logged[^audit].\n\n[^1]: Policy.\n\n[^audit]: Audit."),
    );
    const refs = [...page.querySelectorAll("a[data-footnote-ref]")];
    const backs = [...page.querySelectorAll("a[data-footnote-backref]")];
    expect(refs.map((link) => target(page, link)?.textContent)).toEqual([
      expect.stringContaining("Policy."),
      expect.stringContaining("Audit."),
    ]);
    expect(backs.map((link) => target(page, link))).toEqual(refs);
    for (const link of [...refs, ...backs]) expect(link.hasAttribute("target")).toBe(false);
    // Every id keeps the sanitizer's anti-clobbering prefix.
    for (const element of page.querySelectorAll("[id]"))
      expect(element.id).toMatch(/^user-content-/);
  });

  it("keeps two documents on one page apart", () => {
    const page = parse(render("First[^1]\n\n[^1]: One.") + render("Second[^1]\n\n[^1]: Two."));
    const notes = [...page.querySelectorAll("a[data-footnote-ref]")].map(
      (link) => target(page, link)?.textContent,
    );
    expect(notes).toEqual([expect.stringContaining("One."), expect.stringContaining("Two.")]);
  });

  it("keeps a repeated conversation message's footnotes in its own copy", () => {
    const text = "Capped[^1]\n\n[^1]: Policy.";
    const page = parse(
      ["m1", "m2"]
        .map((id) => `<article>${renderConversationMarkdown(text, { messageId: id })}</article>`)
        .join(""),
    );
    for (const message of page.querySelectorAll("article")) {
      const links = [...message.querySelectorAll("a[href^='#']")];
      expect(links).toHaveLength(2);
      for (const link of links) expect(message.contains(target(page, link))).toBe(true);
    }
  });
});
