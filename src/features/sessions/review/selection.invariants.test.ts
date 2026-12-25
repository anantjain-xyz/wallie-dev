// @vitest-environment jsdom

import fc from "fast-check";
import { afterEach, expect, it } from "vitest";

import { renderMarkdownToHtml } from "@/components/shared/markdown-content.server";

import { selectedArtifactSourceAnchor } from "./selection";

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const word = fc.constantFrom("retry", "café", "🚀 launch", "é", "two words");
const inline = fc.tuple(
  word,
  fc.constantFrom(
    (text: string) => text,
    (text: string) => `**${text}**`,
    (text: string) => `*${text}*`,
    (text: string) => `\`${text}\``,
    (text: string) => `[**${text}**](https://example.com)`,
  ),
);
const line = fc
  .array(inline, { minLength: 1, maxLength: 3 })
  .map((parts) => parts.map(([text, format]) => format(text)).join(" then "));
const artifact = fc
  .array(
    fc.tuple(
      line,
      fc.constantFrom(
        (text: string) => text,
        (text: string) => `## ${text}`,
        (text: string) => `- ${text}`,
        (text: string) => `> ${text}`,
        (text: string) => `\`\`\`\n${text}\n\`\`\``,
      ),
    ),
    { minLength: 1, maxLength: 4 },
  )
  .map((blocks) => blocks.map(([text, format]) => format(text)).join("\n\n"));

/** Every element boundary at the same place as the start or the end of `text`, innermost first. */
function elementBoundaries(root: Element, text: Node, edge: "start" | "end") {
  const boundaries: { node: Node; offset: number }[] = [];
  for (let node = text; node !== root && node.parentNode; node = node.parentNode) {
    const index = [...node.parentNode.childNodes].indexOf(node as ChildNode);
    boundaries.push({ node: node.parentNode, offset: edge === "start" ? index : index + 1 });
    if (edge === "start" ? node.previousSibling : node.nextSibling) break;
  }
  return boundaries;
}

// Fix: fa5d7b06 (#625)
it("anchors a selection of whole text runs to the same source whether its ends are text positions or any element boundary at the same place", () => {
  fc.assert(
    fc.property(
      artifact,
      fc.nat(),
      fc.nat(),
      fc.nat(6),
      fc.nat(6),
      (source, one, two, startLevel, endLevel) => {
        document.body.innerHTML = renderMarkdownToHtml(source, true);
        const root = document.body;
        const runs = [...root.querySelectorAll<HTMLElement>("[data-ts]")];
        fc.pre(runs.length > 0);
        const [first, last] = [one % runs.length, two % runs.length].sort((a, b) => a - b);
        const [from, to] = [runs[first!]!, runs[last!]!];
        const startText = from.firstChild!;
        const endText = to.lastChild!;
        const starts = [
          { node: startText, offset: 0 },
          ...elementBoundaries(root, startText, "start"),
        ];
        const ends = [
          { node: endText, offset: endText.textContent!.length },
          ...elementBoundaries(root, endText, "end"),
        ];
        const start = starts[startLevel % starts.length]!;
        const end = ends[endLevel % ends.length]!;

        const selection = window.getSelection()!;
        selection.removeAllRanges();
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        selection.addRange(range);

        const anchor = selectedArtifactSourceAnchor(root, source);
        const points = [...source];
        const [ts, te] = [Number(from.dataset.ts), Number(to.dataset.te)];
        expect(anchor).toMatchObject({ start: ts, end: te, quote: points.slice(ts, te).join("") });
        expect(anchor!.quote.startsWith(from.textContent!)).toBe(true);
        expect(anchor!.quote.endsWith(to.textContent!)).toBe(true);
      },
    ),
    { numRuns: 200 },
  );
});
