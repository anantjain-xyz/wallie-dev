// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";

import { renderMarkdownToHtml } from "@/components/shared/markdown-content.server";
import { artifactPassageRanges, indexArtifactText } from "./artifact-passage";
import { selectedArtifactSourceAnchor } from "./selection";
import { createArtifactSourceAnchor, validateArtifactSourceAnchor } from "./source-anchor";

beforeEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});
function select(source: string, text: string, occurrence = 0, from = 0, to = text.length) {
  document.body.innerHTML = renderMarkdownToHtml(source, true);
  const root = document.body.firstElementChild as HTMLElement;
  const span = [...root.querySelectorAll("[data-ts]")].filter((node) => node.textContent === text)[
    occurrence
  ]!;
  const range = document.createRange();
  range.setStart(span.firstChild!, from);
  range.setEnd(span.firstChild!, to);
  window.getSelection()!.addRange(range);
  return selectedArtifactSourceAnchor(root, source);
}

describe("rendered artifact source selection", () => {
  it("uses exact code point positions for repeated text with astral and combining characters", () => {
    const source = "# 🚀\n\nRepeat café é\n\nRepeat café é";
    const anchor = select(source, "Repeat café é", 1, 7, 13)!;
    expect(anchor.quote).toBe("café e");
    expect(anchor.start).toBe(Array.from(source.slice(0, source.lastIndexOf("café"))).length);
    expect(validateArtifactSourceAnchor(source, anchor)).toBe(true);
  });
  it("maps text inside formatting without guessing from matching text", () => {
    expect(select("A **retry** then retry", "retry")?.quote).toBe("retry");
  });
  it("reopens the second exact selection after an astral character", () => {
    const source = "Repeat 🚀 café\n\nRepeat 🚀 café";
    const anchor = select(source, "Repeat 🚀 café", 1, 10, 14)!;
    const text = indexArtifactText(document.body);
    const ranges = artifactPassageRanges(text, anchor);
    expect(ranges.map((range) => range.toString())).toEqual(["café"]);
    expect(ranges[0]?.startContainer).toBe(text[1]?.node);
  });
  it("projects a whole transformed block and leaves partial source syntax for Raw", () => {
    const source = "café &amp; tea";
    document.body.innerHTML = renderMarkdownToHtml(source, true);
    const text = indexArtifactText(document.body);
    const wholeAnchor = createArtifactSourceAnchor(source, 0, Array.from(source).length);
    expect(artifactPassageRanges(text, wholeAnchor).map((range) => range.toString())).toEqual([
      "café & tea",
    ]);
    const rawAnchor = createArtifactSourceAnchor(source, 5, 10);
    expect(artifactPassageRanges(text, rawAnchor)).toEqual([]);

    const raw = document.createElement("pre");
    raw.dataset.ts = "0";
    raw.dataset.te = String(source.length);
    raw.textContent = source;
    document.body.replaceChildren(raw);
    expect(artifactPassageRanges(indexArtifactText(document.body), rawAnchor)[0]?.toString()).toBe(
      "&amp;",
    );
  });
  it.each([
    ["[label](https://example.com) tail", "https://example.com) tail"],
    ["head [label](https://example.com)", "head [label](https://example.com)"],
  ])("leaves a selection with a source-only boundary for Raw in %s", (source, quote) => {
    document.body.innerHTML = renderMarkdownToHtml(source, true);
    const start = source.indexOf(quote);
    const anchor = createArtifactSourceAnchor(source, start, start + quote.length);
    expect(artifactPassageRanges(indexArtifactText(document.body), anchor)).toEqual([]);
  });
  it("keeps a block selection renderable when only its trailing whitespace is omitted", () => {
    const source = "🚀 Reconnect.\n\nNext block.";
    document.body.innerHTML = renderMarkdownToHtml(source, true);
    const paragraphAnchor = createArtifactSourceAnchor(
      source,
      0,
      Array.from("🚀 Reconnect.\n\n").length,
    );
    const ranges = artifactPassageRanges(indexArtifactText(document.body), paragraphAnchor);
    expect(ranges.map((range) => range.toString())).toEqual(["🚀 Reconnect."]);
  });
  it("maps an exact code block", () => {
    const source = "```ts\nconst rocket = '🚀';\n```";
    expect(select(source, "const rocket = '🚀';\n", 0, 6, 12)?.quote).toBe("rocket");
  });
  it("does not invent coordinates for decoded entities", () => {
    document.body.innerHTML = renderMarkdownToHtml("café &amp; tea", true);
    expect(document.querySelector("[data-ts]")).toBeNull();
  });
  it("maps paragraph element boundaries across formatted text nodes", () => {
    const source = "A **retry** then `code` 🚀.";
    document.body.innerHTML = renderMarkdownToHtml(source, true);
    const paragraph = document.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()!.addRange(range);
    expect(selectedArtifactSourceAnchor(document.body, source)).toEqual(
      createArtifactSourceAnchor(source, 0, Array.from(source).length),
    );
  });
  it("rejects a selection that would lose words without source coordinates", () => {
    const source = "Fish &amp; chips\n\nPlain\n\nTea &amp; cake";
    document.body.innerHTML = renderMarkdownToHtml(source, true);
    const [first, plain, last] = document.querySelectorAll("p");
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(first!, 0, plain!, 1);
    expect(selectedArtifactSourceAnchor(document.body, source)).toBeNull();
    selection.setBaseAndExtent(plain!, 0, last!, 1);
    expect(selectedArtifactSourceAnchor(document.body, source)).toBeNull();
    selection.setBaseAndExtent(first!, 1, last!, 0);
    expect(selectedArtifactSourceAnchor(document.body, source)?.quote).toBe("Plain");
  });
  it("keeps every word of a triple-clicked paragraph that ends without source coordinates", () => {
    const source = "**Note** fish &amp; chips\n\nNext";
    document.body.innerHTML = renderMarkdownToHtml(source, true);
    const note = document.querySelector("strong [data-ts]")!.firstChild!;
    // Browsers end a triple-click at the start of the next block.
    window.getSelection()!.setBaseAndExtent(note, 0, document.querySelectorAll("p")[1]!, 0);
    expect(selectedArtifactSourceAnchor(document.body, source)?.quote.trim()).toBe(
      "Note** fish &amp; chips",
    );
  });
  it("maps Raw element boundaries and preserves CRLF and Unicode", () => {
    const source = "# 🚀\r\n\r\nRepeat é\r\nRepeat é";
    const pre = document.createElement("pre");
    pre.dataset.ts = "0";
    pre.dataset.te = String(Array.from(source).length);
    pre.textContent = source;
    document.body.append(pre);
    const range = document.createRange();
    range.selectNodeContents(pre);
    window.getSelection()!.addRange(range);
    expect(selectedArtifactSourceAnchor(document.body, source)).toEqual(
      createArtifactSourceAnchor(source, 0, Array.from(source).length),
    );
  });
  it("rejects oversized selections instead of truncating their coordinates", () => {
    expect(select("x".repeat(10001), "x".repeat(10001))).toBeNull();
  });
  it("rejects a UTF-16 boundary inside an astral character", () => {
    expect(select("A🚀B", "A🚀B", 0, 1, 2)).toBeNull();
  });
  it("rejects a selection outside the reader", () => {
    select("hello", "hello");
    expect(selectedArtifactSourceAnchor(document.createElement("div"), "hello")).toBeNull();
  });
  it("cannot accept source-coordinate attributes from untrusted Markdown", () => {
    const html = renderMarkdownToHtml('<span data-ts="0" onclick="evil()">Fake</span>', true);
    expect(html).not.toContain('data-ts="0"');
    expect(html).not.toContain("onclick");
  });
});
